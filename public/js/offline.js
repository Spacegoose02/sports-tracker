// The offline page's Try again button (no inline handlers: the site sends a
// Content-Security-Policy that blocks them).
document.getElementById('retryBtn').addEventListener('click', () => location.reload());
