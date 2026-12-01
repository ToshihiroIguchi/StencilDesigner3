/**
 * Detects the same app open in another tab of this browser. Documents live in shared
 * storage and each tab saves its whole state, so the tab that saves last silently
 * overwrites the other's edits. BroadcastChannel also works on plain-HTTP LAN origins,
 * where navigator.locks does not.
 */
const CHANNEL_NAME = 'stencil-designer-tabs';

/**
 * Calls `onOtherTab` once if another tab is already open when this one starts, or opens later.
 * Returns a function that stops listening.
 */
export function watchOtherTabs(onOtherTab: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel(CHANNEL_NAME);
  let warned = false;
  const warn = () => {
    if (warned) return;
    warned = true;
    onOtherTab();
  };
  channel.onmessage = (e: MessageEvent) => {
    if (e.data === 'hello') {
      // A tab opened after this one: tell it that this tab exists, and warn here too.
      channel.postMessage('present');
      warn();
    } else if (e.data === 'present') {
      warn();
    }
  };
  channel.postMessage('hello');
  return () => channel.close();
}
