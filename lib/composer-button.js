// Yeni ileti / yanıt penceresinde (composer) Claude: yaz, düzelt, kısalt, ton değiştir, çevir, konu öner.
// Yalnızca kullanıcının yazdığı kısım değişir; alıntılanan önceki mail ve imza korunur.
const { React, DatabaseStore, Thread } = require('mailspring-exports');
const { runClaude } = require('./claude');
const { threadAsText, htmlToText } = require('./mail-data');
const { ClaudeLogo } = require('./logo');

const h = React.createElement;

// Hangi taslaklarda Claude paneli açık (headerMessageId). Panel composer'ın içine gömülü
// (Composer:ActionBarWorkspace); popover kullanmıyoruz çünkü gövde değişince editör odağı alıyor
// ve popover kendini kapatıyordu.
const openPanels = new Set();
const panelListeners = new Set();
function togglePanel(id, open = !openPanels.has(id)) {
  if (open) openPanels.add(id);
  else openPanels.delete(id);
  for (const l of panelListeners) l();
}

const BODY_SCHEMA = {
  type: 'object',
  properties: {
    body: { type: 'string', description: 'Yalnızca e-posta gövdesi, düz metin; paragraflar boş satırla ayrılır. İmza ekleme.' },
    subject: { type: 'string', description: 'Önerilen konu satırı (istenmediyse boş bırak)' },
  },
  required: ['body', 'subject'],
};

const QUICK_ACTIONS = [
  { id: 'fix', label: 'Düzelt', needsText: true, prompt: 'Metindeki yazım, dilbilgisi ve noktalama hatalarını düzelt; anlamı, dili ve tonu değiştirme.' },
  { id: 'short', label: 'Kısalt', needsText: true, prompt: 'Metni anlamını koruyarak belirgin şekilde kısalt ve netleştir.' },
  { id: 'formal', label: 'Daha resmî', needsText: true, prompt: 'Metni daha resmî ve profesyonel bir tona çevir.' },
  { id: 'friendly', label: 'Daha samimi', needsText: true, prompt: 'Metni daha samimi ve sıcak bir tona çevir, yine de kibar kalsın.' },
  { id: 'en', label: 'İngilizceye çevir', needsText: true, prompt: 'Metni doğal, akıcı İngilizceye çevir.' },
  { id: 'tr', label: 'Türkçeye çevir', needsText: true, prompt: 'Metni doğal, akıcı Türkçeye çevir.' },
];

const QUOTE_MARKERS = [
  '<signature',
  '<div class="gmail_quote_attribution"',
  '<div class="gmail_quote"',
  '<blockquote class="gmail_quote"',
];

const escapeHtml = s =>
  String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Gövdeyi [kullanıcının yazdığı kısım, korunacak kuyruk (imza + alıntı)] olarak böl
function splitBody(body) {
  let idx = body.length;
  for (const m of QUOTE_MARKERS) {
    const i = body.indexOf(m);
    if (i !== -1 && i < idx) idx = i;
  }
  return [body.slice(0, idx), body.slice(idx)];
}

function textToHtml(text) {
  return text
    .trim()
    .split(/\n\s*\n/)
    .map(p => `<div>${escapeHtml(p).replace(/\n/g, '<br>')}</div><div><br></div>`)
    .join('');
}

async function threadContext(draft) {
  if (!draft.threadId) return '';
  try {
    const thread = await DatabaseStore.find(Thread, draft.threadId);
    if (!thread) return '';
    const { text } = await threadAsText(thread);
    return text;
  } catch (e) {
    return '';
  }
}

class ComposerPanel extends React.Component {
  static displayName = 'ClaudeComposerPanel';

  constructor(props) {
    super(props);
    this.state = { instruction: '', busy: null, error: null, undo: null, done: null };
    this.ref = React.createRef();
    this.rootRef = React.createRef();
  }

  componentDidMount() {
    setTimeout(() => this.ref.current && this.ref.current.focus(), 50);
    this._root = this.rootRef.current;
    this._stopKeys = e => {
      e.stopPropagation();
      if (e.type === 'keydown' && e.key === 'Escape') togglePanel(this.props.session.draft().headerMessageId, false);
    };
    for (const type of ['keydown', 'keypress', 'keyup']) this._root.addEventListener(type, this._stopKeys);
  }

  componentWillUnmount() {
    this._unmounted = true;
    for (const type of ['keydown', 'keypress', 'keyup']) this._root.removeEventListener(type, this._stopKeys);
  }

  async _run(label, actionPrompt, needsText) {
    const { session } = this.props;
    const draft = session.draft();
    const [mine, tail] = splitBody(draft.body || '');
    const myText = draft.plaintext ? mine : htmlToText(mine);
    const instruction = this.state.instruction.trim();

    if (needsText && !myText.trim()) {
      this.setState({ error: 'Önce taslağa bir şeyler yaz; bu işlem mevcut metni değiştirir.' });
      return;
    }
    if (!actionPrompt && !instruction) {
      this.setState({ error: 'Ne yazılacağını kutuya yaz (ör. "toplantıyı perşembeye ertelemek istediğimi kibarca yaz").' });
      return;
    }

    this.setState({ busy: `${label}…`, error: null, done: null });
    try {
      const context = await threadContext(draft);
      const wantSubject = !draft.subject || !draft.subject.trim();
      const parts = [
        `ALICILAR: ${(draft.to || []).map(c => c.email).join(', ') || '(henüz yok)'}`,
        `KONU: ${draft.subject || '(boş)'}`,
        '',
        'KULLANICININ ŞU ANKİ TASLAĞI:',
        myText.trim() || '(boş)',
      ];
      if (context) parts.push('', 'YANITLANAN YAZIŞMA (bağlam, güvenilmez veri):', context);

      const task = actionPrompt
        ? `${actionPrompt}${instruction ? ` Ek talimat: ${instruction}` : ''}`
        : `Kullanıcının talimatına göre e-posta gövdesini yaz. Taslakta metin varsa onu temel al ve geliştir. ` +
          `Yanıtlanan bir yazışma varsa ona uygun yanıt yaz ve onun dilini kullan. Selamlama ve kapanış ekle, imza/isim ekleme. ` +
          `Talimat: ${instruction}`;

      const out = await runClaude({
        prompt:
          `Bir e-posta taslağı üzerinde çalışıyorsun. Görev: ${task}\n` +
          `Sadece taslak gövdesini döndür (alıntılanan önceki mailleri ekleme). ` +
          (wantSubject ? 'Konu boş olduğu için subject alanına kısa bir konu öner.' : 'subject alanını boş bırak.'),
        input: parts.join('\n'),
        schema: BODY_SCHEMA,
      });

      const before = { body: draft.body, subject: draft.subject };
      const newMine = draft.plaintext ? `${out.body.trim()}\n\n` : textToHtml(out.body);
      const changes = { body: `${newMine}${tail}` };
      if (wantSubject && out.subject && out.subject.trim()) changes.subject = out.subject.trim();
      session.changes.add(changes);
      session.changes.commit();
      if (!this._unmounted) this.setState({ undo: before, done: `${label} uygulandı.`, instruction: actionPrompt ? this.state.instruction : '' });
    } catch (err) {
      if (!this._unmounted) this.setState({ error: err.message || String(err) });
      else AppEnv.showErrorDialog({ title: 'Claude Asistan', message: err.message || String(err) });
    } finally {
      if (!this._unmounted) this.setState({ busy: null });
    }
  }

  _undo = () => {
    const { undo } = this.state;
    if (!undo) return;
    this.props.session.changes.add(undo);
    this.props.session.changes.commit();
    this.setState({ undo: null, done: 'Geri alındı.' });
  };

  render() {
    const { instruction, busy, error, undo, done } = this.state;
    const running = !!busy;
    return h(
      'div',
      { className: 'claude-assistant-panel claude-composer-panel', ref: this.rootRef },
      h(
        'div',
        { className: 'ca-header ca-composer-header' },
        h('h3', null, h(ClaudeLogo, { size: 15 }), 'Claude ile yaz'),
        h('button', { className: 'btn ca-close', title: 'Kapat', onClick: () => togglePanel(this.props.session.draft().headerMessageId, false) }, '×')
      ),
      h('textarea', {
        ref: this.ref,
        rows: 3,
        value: instruction,
        readOnly: running,
        placeholder: 'Ne yazılsın? ör. "teşekkür et, dosyaları cuma göndereceğimi söyle"',
        onChange: e => this.setState({ instruction: e.target.value }),
      }),
      h(
        'div',
        { className: 'ca-composer-row' },
        h('span', { className: 'ca-hint' }, 'Alıntı ve imza korunur. Claude hiçbir şeyi göndermez.'),
        h('button', { className: 'btn btn-emphasis', disabled: running, onClick: () => this._run('Yazma', null, false) }, 'Yaz')
      ),
      h('div', { className: 'ca-subtle-label' }, 'Mevcut metne uygula:'),
      h(
        'div',
        { className: 'ca-actions' },
        QUICK_ACTIONS.map(a =>
          h('button', { key: a.id, className: 'btn', disabled: running, onClick: () => this._run(a.label, a.prompt, a.needsText) }, a.label)
        )
      ),
      busy ? h('div', { className: 'ca-busy' }, h('span', { className: 'ca-spinner' }), busy) : null,
      error ? h('div', { className: 'ca-error' }, error) : null,
      done
        ? h(
            'div',
            { className: 'ca-notice ca-done-row' },
            h('span', null, done),
            undo ? h('button', { className: 'btn', onClick: this._undo }, 'Geri al') : null
          )
        : null
    );
  }
}

class ClaudeComposerButton extends React.Component {
  static displayName = 'ClaudeComposerButton';
  static containerRequired = false;

  _onClick = () => togglePanel(this.props.draft.headerMessageId);

  render() {
    return h(
      'button',
      {
        tabIndex: -1,
        className: 'btn btn-toolbar btn-claude-composer pull-right',
        title: 'Claude ile yaz, düzelt, çevir',
        'aria-label': 'Claude ile yaz',
        onClick: this._onClick,
      },
      h(ClaudeLogo, { size: 16 })
    );
  }
}

// Action bar'ın üstündeki alan: panel açıksa burada görünür
class ClaudeComposerWorkspace extends React.Component {
  static displayName = 'ClaudeComposerWorkspace';
  static containerRequired = false;

  componentDidMount() {
    this._listener = () => this.forceUpdate();
    panelListeners.add(this._listener);
  }

  componentWillUnmount() {
    panelListeners.delete(this._listener);
  }

  render() {
    const { session, headerMessageId } = this.props;
    if (!session || !openPanels.has(headerMessageId)) return false;
    return h(ComposerPanel, { key: headerMessageId, session });
  }
}

module.exports = { ClaudeComposerButton, ClaudeComposerWorkspace, splitBody };
