const { React, ReactDOM } = require('mailspring-exports');
const { Actions, ComponentRegistry, WorkspaceStore } = require('mailspring-exports');
const AssistantPanel = require('./assistant-panel');
const { SearchModal } = require('./search-modal');
const { ClaudeComposerButton, ClaudeComposerWorkspace } = require('./composer-button');
const { ClaudeLogo } = require('./logo');

const h = React.createElement;

// Mailspring'in yerleşik modal'ı arka planı beyaza sabitliyor (koyu temada okunmuyor);
// bu yüzden temaya uyan, butona bağlı popover kullanıyoruz.
function openPopoverAt(element, component) {
  const rect = element
    ? element.getBoundingClientRect()
    : { top: 40, bottom: 40, left: window.innerWidth / 2, right: window.innerWidth / 2, width: 0, height: 0 };
  Actions.openPopover(component, { originRect: rect, direction: 'down', fallbackDirection: 'up', closeOnAppBlur: false });
}

function openSearch() {
  const anchor =
    document.querySelector('.btn-claude-search') || document.querySelector('.thread-search-bar');
  openPopoverAt(anchor, h(SearchModal));
}

// Thread araç çubuğu (tek thread açıkken ve liste çoklu seçimdeyken görünür)
class ClaudeToolbarButton extends React.Component {
  static displayName = 'ClaudeToolbarButton';
  static containerRequired = false;

  _onClick = () => {
    const threads = this.props.items || [];
    if (!threads.length) return;
    openPopoverAt(ReactDOM.findDOMNode(this), h(AssistantPanel, { threads }));
  };

  render() {
    if (!this.props.items || this.props.items.length === 0) return false;
    return h(
      'button',
      {
        className: 'btn btn-toolbar btn-claude-assistant',
        title: 'Claude Asistan: özet, yanıt, temizlik, yazdır',
        'aria-label': 'Claude Asistan',
        onClick: this._onClick,
      },
      h(ClaudeLogo, { size: 16 })
    );
  }
}

// Arama çubuğunun hemen sağındaki buton
class ClaudeSearchButton extends React.Component {
  static displayName = 'ClaudeSearchButton';
  static containerRequired = false;

  render() {
    return h(
      'button',
      {
        className: 'btn-claude-search',
        title: 'Maillerine soru sor ya da doğal dille ara (Ctrl+Shift+K)',
        onClick: openSearch,
      },
      h(ClaudeLogo, { size: 13 }),
      h('span', null, 'Sor / Ara')
    );
  }
}

let commandDisposable = null;

function activate() {
  ComponentRegistry.register(ClaudeToolbarButton, { role: 'ThreadActionsToolbarButton' });
  ComponentRegistry.register(ClaudeComposerButton, { role: 'Composer:ActionButton' });
  ComponentRegistry.register(ClaudeComposerWorkspace, { role: 'Composer:ActionBarWorkspace' });
  ComponentRegistry.register(ClaudeSearchButton, {
    location: WorkspaceStore.Location.ThreadList.Toolbar,
  });
  commandDisposable = AppEnv.commands.add(document.body, 'claude-assistant:search', openSearch);
}

function deactivate() {
  ComponentRegistry.unregister(ClaudeToolbarButton);
  ComponentRegistry.unregister(ClaudeComposerButton);
  ComponentRegistry.unregister(ClaudeComposerWorkspace);
  ComponentRegistry.unregister(ClaudeSearchButton);
  if (commandDisposable) commandDisposable.dispose();
}

module.exports = { activate, deactivate };
