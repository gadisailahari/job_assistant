export default defineBackground(() => {
  // Clicking the toolbar icon opens the side panel.
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install") chrome.runtime.openOptionsPage();
  });
});
