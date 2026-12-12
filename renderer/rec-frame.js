/**
 * The recording frame: a thin border around the screen and a chip with a
 * blinking dot.
 *
 * The window is transparent and takes no mouse: the only things in it are the
 * border and the label. The state comes from the main process.
 */
import './rec-frame.css';
import en from '../src/locales/en.json';
import ru from '../src/locales/ru.json';

const label = document.getElementById('label');
const dicts = { en, ru };
let dict = dicts.en;

function render(state) {
  const paused = state === 'paused';
  document.body.classList.toggle('paused', paused);
  label.textContent = paused ? dict['rec.frame.paused'] : dict['rec.frame.recording'];
}

render('recording');
if (window.puuushChrome) {
  window.puuushChrome.onState((payload) => {
    if (!payload) return;
    if (payload.lang) document.documentElement.lang = payload.lang;
    dict = dicts[payload.lang] || dicts.en;
    render(payload.state);
  });
}
