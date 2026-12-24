// Unisce pagina e script in index.html, che è ciò che GitHub Pages mostra.
const fs = require('fs');
const path = require('path');
const src = (f) => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8');
const html = src('index.html').replace(/<script src="([^"]+)"><\/script>/g, (_, f) => `<script>\n${src(f)}</script>`);
fs.writeFileSync(path.join(__dirname, 'index.html'), html);
