// Applies the saved theme before first paint, so dark mode doesn't flash.
try {
  var t = localStorage.getItem('atax-theme') || 'system'
  var dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  if (dark) document.documentElement.classList.add('dark')
} catch (e) {}
