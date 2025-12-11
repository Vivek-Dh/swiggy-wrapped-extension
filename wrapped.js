let port = null;

document.addEventListener('DOMContentLoaded', async () => {
  const stored = await chrome.storage.local.get(['geminiApiKey']);
  if (stored.geminiApiKey) document.getElementById('apiKey').value = stored.geminiApiKey;
  
  // Modal Close Logic
  const modal = document.getElementById('modal-overlay');
  document.getElementById('closeModal').onclick = () => closeModal();
  modal.onclick = (e) => { if(e.target === modal) closeModal(); };
});

document.getElementById('startBtn').addEventListener('click', async () => {
  const apiKey = document.getElementById('apiKey').value.trim();
  const months = parseInt(document.getElementById('timeRange').value);
  if (!apiKey) return alert("Please enter API Key");

  switchScreen('loading-screen');
  await chrome.storage.local.set({ geminiApiKey: apiKey });

  port = chrome.runtime.connect({ name: "swiggy-wrapped-connection" });
  port.onMessage.addListener(handleMessage);
  port.postMessage({ action: "START_WRAPPED", apiKey, months });
});

document.getElementById('restartBtn').addEventListener('click', () => window.location.reload());

function handleMessage(msg) {
  if (msg.type === 'STATUS_UPDATE') document.getElementById('statusText').innerText = msg.text.toUpperCase();
  else if (msg.type === 'PROGRESS') document.getElementById('progressBar').style.width = msg.percent + '%';
  else if (msg.type === 'RESULT') {
    renderCards(msg.data);
    switchScreen('result-screen');
  }
  else if (msg.type === 'ERROR') {
    alert("Error: " + msg.text);
    switchScreen('setup-screen');
  }
}

function switchScreen(id) {
  document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.screen').forEach(el => el.classList.add('hidden'));
  const target = document.getElementById(id);
  target.classList.remove('hidden');
  target.classList.add('active');
}

function renderCards(markdown) {
  const container = document.getElementById('cardsContainer');
  container.innerHTML = ''; 

  // Split content by headers
  const sections = markdown.split(/^# /gm).filter(s => s.trim().length > 0);

  sections.forEach((section) => {
    const lines = section.trim().split('\n');
    const title = lines[0];
    const rawContent = lines.slice(1).join('\n');

    // Basic HTML parsing
    const htmlContent = rawContent
      .replace(/\*\*(.*)\*\*/g, '<strong>$1</strong>')
      .replace(/^- (.*)/gm, '<li>$1</li>')
      .replace(/\n/g, '<br>');

    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
        <div class="header">${title}</div>
        <div class="content-preview">${htmlContent}</div>
    `;
    
    // CLICK TO OPEN MODAL
    card.onclick = () => openModal(title, htmlContent);
    
    container.appendChild(card);
  });
}

function openModal(title, content) {
  document.getElementById('modalTitle').innerText = title;
  document.getElementById('modalBody').innerHTML = content;
  
  const modal = document.getElementById('modal-overlay');
  modal.style.display = 'flex'; // Make visible
  
  // Trigger animation after a tiny delay
  setTimeout(() => {
      modal.style.opacity = '1';
      modal.querySelector('.modal-content').style.transform = 'scale(1)';
  }, 10);
}

function closeModal() {
  const modal = document.getElementById('modal-overlay');
  modal.style.opacity = '0';
  modal.querySelector('.modal-content').style.transform = 'scale(0.9)';
  
  // Wait for animation to finish before hiding
  setTimeout(() => {
      modal.style.display = 'none';
  }, 300);
}