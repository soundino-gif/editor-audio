# Editor audio

Editor audio per iPad che gira nel browser. I file restano sul dispositivo.

`node build.js` genera `index.html`; `node --test test/*.test.js` esegue le prove (serve ffmpeg).

L'esportazione MP3 usa [lamejs](https://github.com/zhuker/lamejs) (LAME, licenza LGPL, https://lame.sourceforge.net), non modificata, in `vendor/`.
