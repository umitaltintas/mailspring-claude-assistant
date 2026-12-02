const { React } = require('mailspring-exports');
const {
  Actions,
  DraftFactory,
  SyncbackDraftTask,
  TaskQueue,
  TaskFactory,
  ChangeStarredTask,
  FocusedContentStore,
} = require('mailspring-exports');
const { runClaude } = require('./claude');
const { threadAsText, threadMeta, refreshThreads } = require('./mail-data');
const { Markdown } = require('./markdown');

const h = React.createElement;

const escapeHtml = s =>
  String(s || '').replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );

const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '2-5 cümlelik özet' },
    key_points: { type: 'array', items: { type: 'string' } },
    action_items: {
      type: 'array',
      items: { type: 'string' },
      description: 'Kullanıcının yapması gerekenler (varsa tarih/kişi ile)',
    },
    needs_reply: { type: 'boolean' },
    priority: { type: 'string', enum: ['yüksek', 'orta', 'düşük'] },
  },
  required: ['summary', 'key_points', 'action_items', 'needs_reply', 'priority'],
};

const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    body: { type: 'string', description: 'Yalnızca yanıt gövdesi, düz metin, paragraflar boş satırla ayrılır' },
  },
  required: ['body'],
};

const CLEANUP_ACTIONS = {
  keep: 'Dokunma',
  archive: 'Arşivle',
  trash: 'Çöpe at',
  star: 'Yıldızla',
  mark_read: 'Okundu yap',
};

const CLEANUP_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          action: { type: 'string', enum: Object.keys(CLEANUP_ACTIONS) },
          reason: { type: 'string', description: 'Kısa gerekçe' },
        },
        required: ['id', 'action', 'reason'],
      },
    },
  },
  required: ['items'],
};

// thread id -> özet; panel kapanıp açılınca sonuç kaybolmasın
const summaryCache = new Map();

class AssistantPanel extends React.Component {
  static displayName = 'ClaudeAssistantPanel';

  constructor(props) {
    super(props);
    this.state = {
      busy: null, // çalışan işlemin adı
      error: null,
      view: null, // 'summary' | 'reply' | 'cleanup'
      summary: props.threads.length === 1 ? summaryCache.get(props.threads[0].id) || null : null,
      replyInstruction: '',
      cleanup: null, // [{id, action, reason, checked}]
      notice: null,
    };
  }

  get single() {
    return this.props.threads.length === 1 ? this.props.threads[0] : null;
  }

  async _run(name, fn) {
    this.setState({ busy: name, error: null, notice: null });
    try {
      await fn();
    } catch (err) {
      console.error('[claude-assistant]', err);
      if (!this._unmounted) this.setState({ error: err.message || String(err) });
      else AppEnv.showErrorDialog({ title: 'Claude Asistan', message: err.message || String(err) });
    } finally {
      if (!this._unmounted) this.setState({ busy: null });
    }
  }

  componentWillUnmount() {
    this._unmounted = true;
  }

  async _ensureSummary() {
    if (this.state.summary) return this.state.summary;
    const { text } = await threadAsText(this.single);
    const summary = await runClaude({
      prompt:
        'Aşağıdaki e-posta yazışmasını analiz et: kısa özet, önemli noktalar, ' +
        'kullanıcının (HESAP satırındaki kişi) yapması gerekenler, yanıt gerekip gerekmediği ve öncelik.',
      input: text,
      schema: SUMMARY_SCHEMA,
    });
    summaryCache.set(this.single.id, summary);
    if (!this._unmounted) this.setState({ summary });
    return summary;
  }

  _onSummarize = () =>
    this._run('Özetleniyor…', async () => {
      this.setState({ view: 'summary' });
      await this._ensureSummary();
    });

  _onReply = () =>
    this._run('Yanıt yazılıyor…', async () => {
      const thread = this.single;
      const { text, messages } = await threadAsText(thread);
      const instruction = this.state.replyInstruction.trim() || 'Uygun, kibar ve kısa bir yanıt yaz.';
      const { body } = await runClaude({
        prompt:
          'Bu yazışmadaki son mesaja, HESAP satırındaki kullanıcı adına bir yanıt e-postası yaz. ' +
          'Yazışmanın dilini kullan. Selamlama ve kapanış ekle ama imza/isim ekleme. ' +
          `Kullanıcının talimatı: ${instruction}`,
        input: text,
        schema: REPLY_SCHEMA,
      });

      const message = messages[messages.length - 1];
      if (!message) throw new Error('Yanıtlanacak mesaj bulunamadı.');
      const draft = await DraftFactory.createDraftForReply({ message, thread, type: 'reply' });
      const html = body
        .trim()
        .split(/\n\s*\n/)
        .map(p => `<div>${escapeHtml(p).replace(/\n/g, '<br>')}</div><br>`)
        .join('');
      draft.body = `${html}${draft.body}`;
      draft.pristine = false;
      const task = new SyncbackDraftTask({ draft });
      Actions.queueTask(task);
      await TaskQueue.waitForPerformLocal(task);
      Actions.closePopover();
      Actions.composePopoutDraft(draft.headerMessageId);
    });

  _onCleanup = () =>
    this._run('Temizlik önerisi hazırlanıyor…', async () => {
      this.setState({ view: 'cleanup', cleanup: null });
      const metas = this.props.threads.map(threadMeta);
      const { items } = await runClaude({
        prompt:
          'Aşağıdaki JSON e-posta thread listesi için her biri adına bir temizlik aksiyonu öner. ' +
          'Bültenler/promosyonlar/otomatik bildirimler genelde arşivlenir; açıkça değersiz spam çöpe atılır; ' +
          'kişisel, iş veya aksiyon gerektiren mailler korunur ya da önemliyse yıldızlanır. Emin değilsen "keep" seç. ' +
          'Her id için tam olarak bir öğe döndür.',
        input: JSON.stringify(metas, null, 1),
        schema: CLEANUP_SCHEMA,
      });
      const known = new Set(metas.map(m => m.id));
      const cleanup = items
        .filter(i => known.has(i.id))
        .map(i => ({ ...i, checked: i.action !== 'keep' && i.action !== 'trash' }));
      if (!this._unmounted) this.setState({ cleanup });
    });

  _onApplyCleanup = () =>
    this._run('Uygulanıyor…', async () => {
      const selected = this.state.cleanup.filter(i => i.checked && i.action !== 'keep');
      const byId = new Map((await refreshThreads(this.props.threads)).map(t => [t.id, t]));
      const group = action => selected.filter(i => i.action === action).map(i => byId.get(i.id)).filter(Boolean);
      const source = 'Claude Asistan';
      const tasks = [];
      const archive = group('archive');
      const trash = group('trash');
      const star = group('star');
      const read = group('mark_read');
      if (archive.length) tasks.push(...TaskFactory.tasksForArchiving({ threads: archive, source }));
      if (trash.length) tasks.push(...TaskFactory.tasksForMovingToTrash({ threads: trash, source }));
      if (star.length) tasks.push(new ChangeStarredTask({ threads: star, starred: true, source }));
      if (read.length) tasks.push(TaskFactory.taskForSettingUnread({ threads: read, unread: false, source }));
      if (tasks.length) Actions.queueTasks(tasks);
      this.setState({
        notice: `${selected.length} thread için işlem uygulandı (Mailspring'de Geri Al ile geri alınabilir).`,
        cleanup: null,
        view: null,
      });
    });

  _onPrint = () =>
    this._run('Özetli yazdırma hazırlanıyor…', async () => {
      const thread = this.single;
      const focused = FocusedContentStore.focused('thread');
      const node = document.querySelector('#message-list');
      if (!focused || focused.id !== thread.id || !node) {
        throw new Error("Yazdırmak için önce thread'i açın (mesaj görünümünde olmalı).");
      }
      const s = await this._ensureSummary();
      const list = arr => (arr.length ? `<ul>${arr.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : '');
      const block = `
        <div style="border:1px solid #bbb;border-radius:6px;padding:12px 16px;margin:12px 0 20px;font-family:sans-serif;">
          <div style="font-weight:bold;margin-bottom:6px;">Claude özeti · öncelik: ${escapeHtml(s.priority)}${
        s.needs_reply ? ' · yanıt bekliyor' : ''
      }</div>
          <div>${escapeHtml(s.summary)}</div>
          ${s.key_points.length ? `<div style="margin-top:8px;font-weight:bold;">Önemli noktalar</div>${list(s.key_points)}` : ''}
          ${s.action_items.length ? `<div style="margin-top:8px;font-weight:bold;">Yapılacaklar</div>${list(s.action_items)}` : ''}
        </div>`;
      Actions.closePopover();
      Actions.printThread(thread, block + node.innerHTML);
    });

  _renderSummary() {
    const s = this.state.summary;
    if (!s) return null;
    const list = (title, arr) =>
      arr && arr.length
        ? h('div', { className: 'ca-section' }, h('h4', null, title), h('ul', null, arr.map((x, i) => h('li', { key: i }, x))))
        : null;
    return h(
      'div',
      { className: 'ca-summary' },
      h(
        'div',
        { className: 'ca-badges' },
        h('span', { className: `ca-badge ${s.priority === 'yüksek' ? 'ca-prio-high' : ''}` }, `Öncelik: ${s.priority}`),
        s.needs_reply ? h('span', { className: 'ca-badge ca-reply' }, 'Yanıt bekliyor') : null
      ),
      h(Markdown, { text: s.summary }),
      list('Önemli noktalar', s.key_points),
      list('Yapılacaklar', s.action_items)
    );
  }

  _renderReply() {
    return h(
      'div',
      { className: 'ca-reply-form' },
      h('label', null, 'Yanıtta ne denmeli? (boş bırakırsan Claude karar verir)'),
      h('textarea', {
        rows: 3,
        value: this.state.replyInstruction,
        placeholder: 'ör. teşekkür et, perşembe 14:00 uygun de, dosyayı yarın göndereceğimi söyle',
        onChange: e => this.setState({ replyInstruction: e.target.value }),
      }),
      h(
        'button',
        { className: 'btn btn-emphasis', disabled: !!this.state.busy, onClick: this._onReply },
        'Taslak oluştur ve aç'
      )
    );
  }

  _renderCleanup() {
    const items = this.state.cleanup;
    if (!items) return null;
    const metas = new Map(this.props.threads.map(t => [t.id, t]));
    const toggle = idx =>
      this.setState({ cleanup: items.map((it, i) => (i === idx ? { ...it, checked: !it.checked } : it)) });
    const setAction = (idx, action) =>
      this.setState({
        cleanup: items.map((it, i) => (i === idx ? { ...it, action, checked: action !== 'keep' } : it)),
      });
    const count = items.filter(i => i.checked && i.action !== 'keep').length;
    return h(
      'div',
      { className: 'ca-cleanup' },
      h(
        'table',
        null,
        h(
          'tbody',
          null,
          items.map((it, idx) => {
            const t = metas.get(it.id);
            return h(
              'tr',
              { key: it.id, className: `ca-act-${it.action}` },
              h(
                'td',
                null,
                h('input', { type: 'checkbox', checked: it.checked, disabled: it.action === 'keep', onChange: () => toggle(idx) })
              ),
              h(
                'td',
                { className: 'ca-subject' },
                h('div', { className: 'ca-subj' }, t ? t.subject || '(konu yok)' : it.id),
                h('div', { className: 'ca-reason' }, it.reason)
              ),
              h(
                'td',
                null,
                h(
                  'select',
                  { value: it.action, onChange: e => setAction(idx, e.target.value) },
                  Object.entries(CLEANUP_ACTIONS).map(([k, v]) => h('option', { key: k, value: k }, v))
                )
              )
            );
          })
        )
      ),
      h(
        'div',
        { className: 'ca-cleanup-footer' },
        h('span', null, 'Çöpe atma önerileri varsayılan olarak işaretsizdir.'),
        h(
          'button',
          { className: 'btn btn-emphasis', disabled: !!this.state.busy || count === 0, onClick: this._onApplyCleanup },
          `Seçili ${count} işlemi uygula`
        )
      )
    );
  }

  render() {
    const { threads } = this.props;
    const { busy, error, view, notice } = this.state;
    const single = this.single;
    const btn = (label, onClick, enabled = true, active = false) =>
      h('button', { className: `btn ${active ? 'btn-emphasis' : ''}`, disabled: !!busy || !enabled, onClick }, label);

    return h(
      'div',
      { className: 'claude-assistant-panel' },
      h(
        'div',
        { className: 'ca-header' },
        h('h3', null, 'Claude Asistan'),
        h('div', { className: 'ca-context' }, single ? single.subject || '(konu yok)' : `${threads.length} thread seçili`)
      ),
      h(
        'div',
        { className: 'ca-actions' },
        btn('Özetle', this._onSummarize, !!single, view === 'summary'),
        btn('Yanıt taslağı', () => this.setState({ view: 'reply' }), !!single, view === 'reply'),
        btn('Temizlik önerisi', this._onCleanup, true, view === 'cleanup'),
        btn('Özetli yazdır / PDF', this._onPrint, !!single)
      ),
      h(
        'div',
        { className: 'ca-body' },
        busy ? h('div', { className: 'ca-busy' }, h('span', { className: 'ca-spinner' }), busy) : null,
        error ? h('div', { className: 'ca-error' }, error) : null,
        notice ? h('div', { className: 'ca-notice' }, notice) : null,
        view === 'summary' ? this._renderSummary() : null,
        view === 'reply' ? this._renderReply() : null,
        view === 'cleanup' ? this._renderCleanup() : null,
        !view && !busy && !error && !notice
          ? h(
              'div',
              { className: 'ca-hint' },
              single
                ? 'Bir işlem seçin. Mail içeriği yalnızca host üzerindeki claude CLI\'a gönderilir.'
                : 'Birden fazla thread seçiliyken temizlik önerisi alabilirsiniz. Özet, yanıt ve yazdırma için tek thread seçin.'
            )
          : null
      )
    );
  }
}

module.exports = AssistantPanel;
