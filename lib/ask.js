// "Maillerime sor": Claude, Mailspring MCP okuma araçlarıyla arayıp okuyarak soruyu cevaplar.
// Durum modül seviyesinde tutulur; popover kapanıp açılsa da iş sürer ve sonuç kaybolmaz.
const { runClaude } = require('./claude');

const ASK_TIMEOUT_MS = 5 * 60 * 1000;

const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    answer: { type: 'string', description: 'Soruya Türkçe, net cevap. Markdown kullan: başlık, **kalın**, maddeler, gerekirse tablo. HTML kullanma.' },
    sources: {
      type: 'array',
      description: 'Cevapta dayanılan thread\'ler (en fazla 8)',
      items: {
        type: 'object',
        properties: { threadId: { type: 'string' }, subject: { type: 'string' } },
        required: ['threadId', 'subject'],
      },
    },
  },
  required: ['answer', 'sources'],
};

let state = { status: 'idle', question: '', steps: [], result: null, error: null };
const listeners = new Set();

function emit(patch) {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
}

function addStep(text) {
  emit({ steps: [...state.steps, text].slice(-8) });
}

function onEvent(ev) {
  if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
    for (const block of ev.message.content) {
      if (block.type !== 'tool_use') continue;
      const tool = String(block.name || '').replace('mcp__mailspring__', '');
      const input = block.input || {};
      if (tool === 'search_mail') addStep(`Aranıyor: ${input.query}`);
      else if (tool === 'get_thread' || tool === 'get_message') addStep('Mail okunuyor…');
      else if (tool === 'list_threads') addStep('Klasör listeleniyor…');
      else if (tool === 'list_folders' || tool === 'list_accounts') addStep('Hesaplar/klasörler inceleniyor…');
    }
  } else if (ev.type === 'user' && ev.message && Array.isArray(ev.message.content)) {
    // get_thread sonucundan konuyu yakala, adımı zenginleştir
    for (const block of ev.message.content) {
      if (block.type !== 'tool_result') continue;
      const text = Array.isArray(block.content) ? block.content.map(c => c.text || '').join('') : String(block.content || '');
      const m = text.match(/"subject"\s*:\s*"((?:[^"\\]|\\.){1,120})/);
      if (m && state.steps.length && state.steps[state.steps.length - 1] === 'Mail okunuyor…') {
        let subj = m[1];
        try {
          subj = JSON.parse(`"${subj}"`);
        } catch (e) {
          // ham hali kalsın
        }
        emit({ steps: [...state.steps.slice(0, -1), `Okundu: ${subj}`] });
      }
    }
  }
}

async function ask(question) {
  if (state.status === 'running') return;
  emit({ status: 'running', question, steps: [], result: null, error: null });
  const today = new Date().toISOString().slice(0, 10);
  try {
    const result = await runClaude({
      prompt: `Kullanıcının sorusu: ${question}`,
      schema: ANSWER_SCHEMA,
      mailTools: true,
      onEvent,
      timeoutMs: ASK_TIMEOUT_MS,
      system:
        `Bugün ${today}. Kullanıcının e-postaları hakkındaki sorusunu Mailspring araçlarıyla (search_mail, get_thread vb.) ` +
        'arayıp gerekli mailleri okuyarak cevapla. Önce hedefli aramalar yap; gerekirse eşanlamlı/İngilizce terimlerle tekrar ara. ' +
        'Sadece maillerde gördüğüne dayan, bulamadığını açıkça söyle, uydurma. Cevabı kısa ve net tut. ' +
        'sources alanına cevapta dayandığın thread\'lerin threadId ve konusunu yaz.',
    });
    emit({ status: 'done', result });
  } catch (err) {
    emit({ status: 'error', error: err.message || String(err) });
  }
}

function reset() {
  if (state.status === 'running') return;
  emit({ status: 'idle', question: '', steps: [], result: null, error: null });
}

module.exports = {
  ask,
  reset,
  getState: () => state,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
