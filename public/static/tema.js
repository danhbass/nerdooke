// o tema de cores escolhido, antes de a página aparecer
try { var t = localStorage.getItem("tema"); if (t) document.documentElement.dataset.tema = t; } catch (e) { /* sem localStorage */ }
