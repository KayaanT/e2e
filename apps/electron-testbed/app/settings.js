const theme = document.querySelector('[data-testid="theme"]');
document.getElementById('dark').addEventListener('change', (event) => {
  theme.textContent = `Theme: ${event.target.checked ? 'dark' : 'light'}`;
});

const vault = document.getElementById('vault').attachShadow({ mode: 'closed' });
vault.innerHTML = '<label>Vault key <input type="password" value="s3cret-vault-key"></label><label>Vault note <input></label>';
