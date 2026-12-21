const form = document.getElementById('sign-in');
const status = document.querySelector('[data-testid="status"]');
const count = document.querySelector('[data-testid="count"]');

void window.testbed.greeting().then((text) => {
  document.getElementById('greeting').textContent = text;
});

const remembered = localStorage.getItem('remembered-user');
if (remembered !== null) {
  form.elements.namedItem('username').value = remembered;
  status.textContent = `Welcome back, ${remembered}`;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const result = await window.testbed.signIn({
    username: String(data.get('username')),
    password: String(data.get('password')),
    plan: String(data.get('plan')),
    remember: data.get('remember') === 'on',
  });
  status.textContent = result.message;
  if (result.ok && data.get('remember') === 'on') localStorage.setItem('remembered-user', String(data.get('username')));
});

document.getElementById('increment').addEventListener('click', () => {
  count.textContent = String(Number(count.textContent) + 1);
});

document.getElementById('open-settings').addEventListener('click', () => {
  void window.testbed.openSettings();
});

document.getElementById('badge-host').attachShadow({ mode: 'open' }).innerHTML = '<span class="badge">Beta</span>';

document.querySelector('[data-testid="handoff"]').addEventListener('focus', () => {
  document.querySelector('[data-testid="username"]').focus();
});

document.querySelector('[data-testid="invite"]').addEventListener('keydown', (event) => event.preventDefault());

document.querySelector('[data-testid="slow"]').addEventListener('focus', () => {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
  }
});

document.getElementById('wide').addEventListener('click', () => {
  document.querySelector('[data-testid="wide-result"]').textContent = 'Wide action ran';
});

let pressed;
document.addEventListener('mousedown', (event) => {
  pressed = event.target.id;
});
document.addEventListener('mouseup', (event) => {
  if (event.target.id !== 'drop-zone') return;
  document.querySelector('[data-testid="drag-result"]').textContent = `Dropped ${pressed || 'nothing'} on the zone`;
});

document.querySelector('[data-testid="laggy"]').addEventListener('keydown', () => {
  const until = Date.now() + 300;
  while (Date.now() < until) {
  }
});

document.getElementById('locked').addEventListener('click', () => {
  document.querySelector('[data-testid="link-result"]').textContent = 'Locked action ran';
});
document.getElementById('unlocked').addEventListener('click', () => {
  document.querySelector('[data-testid="link-result"]').textContent = 'Unlocked action ran';
});
document.getElementById('archive-link').addEventListener('click', (event) => {
  event.preventDefault();
  document.querySelector('[data-testid="link-result"]').textContent = 'Archive opened';
});

document.querySelector('[data-testid="attachment"]').addEventListener('change', (event) => {
  document.querySelector('[data-testid="attachment-name"]').textContent = Array.from(event.target.files, (file) => file.name).join(', ');
});

setTimeout(() => {
  const room = document.querySelector('[data-testid="room"]');
  room.replaceChildren(...['Lobby', 'Studio'].map((name) => new Option(name)));
}, 300);

const items = document.getElementById('items');
for (let index = 1; index <= 40; index += 1) {
  const item = document.createElement('li');
  item.textContent = `Item ${index}`;
  items.append(item);
}

const lateCheck = document.querySelector('[data-testid="late-check"]');
lateCheck.addEventListener('click', () => {
  setTimeout(() => lateCheck.setAttribute('aria-checked', String(lateCheck.getAttribute('aria-checked') !== 'true')), 150);
});

document.addEventListener('keydown', (event) => {
  document.querySelector('[data-testid="key-result"]').textContent = `Key ${event.key}`;
});

customElements.define('word-button', class extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = '<button type="button"><slot></slot></button>';
    root.querySelector('button').addEventListener('click', () => {
      document.querySelector('[data-testid="word-result"]').textContent = 'Word button clicked';
    });
  }
});

document.getElementById('ask').addEventListener('click', () => {
  document.querySelector('[data-testid="ask-result"]').textContent = `confirm returned ${confirm('Sure?')}`;
});

document.getElementById('open-vault').addEventListener('click', () => document.getElementById('vault-dialog').showModal());
