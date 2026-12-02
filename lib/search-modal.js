const { React } = require('mailspring-exports');
const { Actions, DatabaseStore, Thread } = require('mailspring-exports');
const { runClaude } = require('./claude');
const askStore = require('./ask');
const { Markdown } = require('./markdown');
const { searchContext } = require('./mail-data');

const h = React.createElement;

const SEARCH_SCHEMA = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'Mailspring arama sorgusu' },
    explanation: { type: 'string', description: 'Sorgunun kısa Türkçe açıklaması' },
  },
  required: ['query', 'explanation'],
};

function buildPrompt(request) {
  const today = new Date();
  const iso = today.toISOString().slice(0, 10);
  const days = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
  return `Kullanıcının doğal dildeki e-posta arama isteğini Mailspring arama sorgusuna çevir.

Bugün: ${iso} (${days[today.getDay()]}).

Mailspring arama sözdizimi (başka operatör YOK):
- serbest kelime: gövde/konu/kişilerde tam metin arar. Çok kelimeli ifade için "çift tırnak".
- from:X   to:X   subject:X   (X: isim, e-posta ya da alan adı parçası; boşluk varsa tırnak)
- is:unread  is:read  is:starred
- has:attachment
- after:YYYY-MM-DD   before:YYYY-MM-DD   (yalnızca ISO tarih kullan)
- in:X  (klasör/etiket adı; yalnızca kullanıcı açıkça klasör/etiket belirtirse ve aşağıdaki listede varsa)
- Mantıksal: boşluk = VE, OR (büyük harf), parantez ( ), NOT

Kurallar:
- Sorguyu kısa ve isabetli tut; tam metin arama kelime bazlıdır, fazla kelime sonuçları daraltır.
- Eşanlamlı/çok dilli terimler için OR kullan, örn. (fatura OR invoice OR receipt).
- "geçen hafta", "son 3 gün" gibi göreli zamanları bugüne göre after:/before: tarihine çevir.

Kullanıcının hesapları: ${JSON.stringify(searchContext().accounts)}
Mevcut etiket/klasörler: ${JSON.stringify(searchContext().labels)}

İstek: ${request}`;
}

let lastMode = 'ask'; // 'ask' | 'search' — son seçilen sekme hatırlanır

async function openThread(threadId) {
  const thread = await DatabaseStore.find(Thread, threadId);
  if (!thread) {
    AppEnv.showErrorDialog({ title: 'Claude Asistan', message: 'Bu thread bulunamadı (silinmiş olabilir).' });
    return;
  }
  Actions.closePopover();
  Actions.setFocus({ collection: 'thread', item: thread });
}

class SearchModal extends React.Component {
  static displayName = 'ClaudeSearchModal';

  constructor(props) {
    super(props);
    const ask = askStore.getState();
    this.state = { text: '', mode: lastMode, busy: false, error: null, ask };
    this.inputRef = React.createRef();
  }

  componentDidMount() {
    this._unsub = askStore.subscribe(ask => !this._unmounted && this.setState({ ask }));
    setTimeout(() => this.inputRef.current && this.inputRef.current.focus(), 50);
  }

  componentWillUnmount() {
    this._unmounted = true;
    if (this._unsub) this._unsub();
  }

  _setMode = mode => {
    lastMode = mode;
    this.setState({ mode, error: null });
    setTimeout(() => this.inputRef.current && this.inputRef.current.focus(), 0);
  };

  _submit = () => (this.state.mode === 'ask' ? this._ask() : this._search());

  _ask = () => {
    const text = this.state.text.trim();
    if (!text || this.state.ask.status === 'running') return;
    this.setState({ text: '' });
    askStore.ask(text);
  };

  _search = async () => {
    const text = this.state.text.trim();
    if (!text || this.state.busy) return;
    this.setState({ busy: true, error: null });
    try {
      const result = await runClaude({ prompt: buildPrompt(text), schema: SEARCH_SCHEMA });
      // popover bu arada kapanmış olsa bile aramayı yap
      if (!this._unmounted) Actions.closePopover();
      Actions.searchQuerySubmitted(result.query);
    } catch (err) {
      if (!this._unmounted) this.setState({ busy: false, error: err.message || String(err) });
    }
  };

  _renderAsk() {
    const { ask } = this.state;
    if (ask.status === 'idle') return null;
    return h(
      'div',
      { className: 'ca-ask' },
      h('div', { className: 'ca-ask-question' }, ask.question),
      ask.status === 'running'
        ? h(
            'div',
            { className: 'ca-ask-steps' },
            h('div', { className: 'ca-busy' }, h('span', { className: 'ca-spinner' }), 'Claude maillerinde arıyor… (genelde 20-60 sn)'),
            ask.steps.map((s, i) => h('div', { key: i, className: 'ca-step' }, s))
          )
        : null,
      ask.status === 'error' ? h('div', { className: 'ca-error' }, ask.error) : null,
      ask.status === 'done' && ask.result
        ? h(
            'div',
            { className: 'ca-ask-result' },
            h(Markdown, { className: 'ca-answer', text: ask.result.answer }),
            ask.result.sources && ask.result.sources.length
              ? h(
                  'div',
                  { className: 'ca-sources' },
                  h('h4', null, 'Kaynak mailler'),
                  ask.result.sources.map(s =>
                    h(
                      'a',
                      { key: s.threadId, className: 'ca-source', title: 'Maili aç', onClick: () => openThread(s.threadId) },
                      s.subject || s.threadId
                    )
                  )
                )
              : null
          )
        : null,
      ask.status !== 'running'
        ? h('button', { className: 'btn ca-ask-clear', onClick: () => askStore.reset() }, 'Temizle')
        : null
    );
  }

  render() {
    const { text, busy, error, mode, ask } = this.state;
    const asking = mode === 'ask';
    const running = asking ? ask.status === 'running' : busy;
    const tab = (m, label) =>
      h('button', { className: `ca-tab ${mode === m ? 'active' : ''}`, onClick: () => this._setMode(m) }, label);
    return h(
      'div',
      { className: `claude-assistant-panel claude-search-modal ${asking && ask.status !== 'idle' ? 'wide' : ''}` },
      h('div', { className: 'ca-header ca-tabs' }, tab('ask', 'Maillerime sor'), tab('search', 'Listede ara')),
      h('input', {
        ref: this.inputRef,
        type: 'text',
        className: 'ca-search-input',
        value: text,
        readOnly: running,
        placeholder: asking
          ? 'ör. Bu hafta Kokpit raporlarında hangi sorunlar tekrarlandı?'
          : "ör. geçen ay Ahmet'ten gelen ekli faturalar",
        onChange: e => this.setState({ text: e.target.value }),
        onKeyDown: e => {
          if (e.key === 'Enter') this._submit();
          if (e.key === 'Escape') Actions.closePopover();
        },
      }),
      h(
        'div',
        { className: 'ca-search-footer' },
        !asking && busy
          ? h('div', { className: 'ca-busy' }, h('span', { className: 'ca-spinner' }), 'Sorgu hazırlanıyor…')
          : h(
              'span',
              { className: 'ca-hint' },
              asking
                ? 'Claude maillerini kendisi arar ve okur (yalnızca okuma). Paneli kapatsan da çalışmaya devam eder.'
                : 'Oluşan sorgu arama çubuğuna yazılır, düzenleyebilirsin.'
            ),
        h('button', { className: 'btn btn-emphasis', disabled: !text.trim() || running, onClick: this._submit }, asking ? 'Sor' : 'Ara')
      ),
      error ? h('div', { className: 'ca-error' }, error) : null,
      asking ? this._renderAsk() : null
    );
  }
}

module.exports = { SearchModal };
