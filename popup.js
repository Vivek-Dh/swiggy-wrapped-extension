document.addEventListener('DOMContentLoaded', () => {
  const launchBtn = document.getElementById('launchBtn');
  if (launchBtn) {
    launchBtn.addEventListener('click', () => {
      // Opens the wrapped.html file in a new full-screen tab
      chrome.tabs.create({ url: 'wrapped.html' });
    });
  }
});