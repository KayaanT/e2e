const nav = [
  { path: '/controls', label: 'Controls' },
  { path: '/scroll', label: 'Scroll' },
  { path: '/browser', label: 'Browser' },
  { path: '/clock', label: 'Clock' },
  { path: '/speed', label: 'Speed' },
  { path: '/about', label: 'About' },
];

const slots = (count, label, height) =>
  Array.from({ length: count }, (_, index) => `<li style="height: ${height}px" data-row="${label} ${index + 1}"></li>`).join('\n');

const pages = {
  '/controls': () => ({
    title: 'Controls',
    body: `<h1>Controls</h1>

       <ul aria-label="Files">
         <li id="file">report.pdf</li>
       </ul>
       <menu id="file-menu" role="menu" aria-label="File actions" hidden>
         <li><button role="menuitem" id="rename">Rename</button></li>
         <li><button role="menuitem" id="trash">Move to trash</button></li>
       </menu>
       <output role="status" aria-label="File state">untouched</output>

       <button id="hold">Hold me</button>
       <button id="twice">Tap me twice</button>
       <output role="status" aria-label="Gesture state">none</output>

       <button id="details-toggle" aria-expanded="false" aria-controls="details">Details</button>
       <p id="details" hidden>The fine print.</p>

       <button id="prepare">Prepare</button>
       <button id="publish" disabled>Publish</button>

       <fieldset>
         <legend>Size</legend>
         <label><input type="radio" name="size" value="s" /> Small</label>
         <label><input type="radio" name="size" value="m" /> Medium</label>
         <label><input type="radio" name="size" value="l" /> Large</label>
       </fieldset>

       <label for="agree">Agree to terms</label>
       <input id="agree" type="checkbox" />

       <label for="newsletter">Subscribe to newsletter</label>
       <input id="newsletter" type="checkbox" />
       <button id="dark-mode" role="switch" aria-checked="false">Dark mode</button>

       <label for="color">Color</label>
       <select id="color" size="3">
         <option value="red">Red</option>
         <option value="green" selected>Green</option>
         <option value="blue">Blue</option>
       </select>

       <label for="coupon">Coupon</label>
       <input id="coupon" value="SAVE10" />

       <label for="first">First</label>
       <input id="first" />
       <label for="second">Second</label>
       <input id="second" />

       <label for="keys">Key log input</label>
       <input id="keys" />
       <output aria-label="Key log"></output>

       <a id="docs" href="/about" data-kind="external" aria-label="Documentation" class="link primary">Docs</a>

       <span data-testid="banner" hidden>Sale</span>
       <span data-testid="banner">Sale</span>

       <ul aria-label="Tickets">
         <li>Ticket A <span class="badge">urgent</span> <button>Close A</button></li>
         <li>Ticket B <button>Close B</button></li>
         <li>Ticket C <span class="badge">urgent</span></li>
       </ul>

       <label for="attachments">Attachments</label>
       <input id="attachments" type="file" multiple />
       <output aria-label="Attachments state">none</output>

       <button id="avatar-button" type="button">Choose avatar</button>
       <input id="avatar" type="file" hidden />
       <output aria-label="Avatar state">none</output>

       <div style="height: 3000px"></div>
       <p id="footnote">Footnote</p>
       <output aria-label="Footnote state">out of view</output>

       <script>
         const fileState = document.querySelector('output[aria-label="File state"]');
         const menu = document.getElementById('file-menu');
         document.getElementById('file').addEventListener('contextmenu', (event) => {
           event.preventDefault();
           menu.hidden = false;
           fileState.textContent = 'menu open';
         });
         document.getElementById('rename').addEventListener('click', () => {
           menu.hidden = true;
           fileState.textContent = 'renamed';
         });
         document.getElementById('trash').addEventListener('click', () => {
           menu.hidden = true;
           fileState.textContent = 'trashed';
         });

         const gesture = document.querySelector('output[aria-label="Gesture state"]');
         let heldAt = 0;
         const hold = document.getElementById('hold');
         hold.addEventListener('pointerdown', () => {
           heldAt = performance.now();
         });
         hold.addEventListener('pointerup', () => {
           const held = Math.round(performance.now() - heldAt);
           gesture.textContent = held >= 500 ? 'long-pressed' : 'tapped';
         });
         document.getElementById('twice').addEventListener('dblclick', () => {
           gesture.textContent = 'double-tapped';
         });

         const toggle = document.getElementById('details-toggle');
         toggle.addEventListener('click', () => {
           const expanded = toggle.getAttribute('aria-expanded') === 'true';
           toggle.setAttribute('aria-expanded', String(!expanded));
           document.getElementById('details').hidden = expanded;
         });

         // Controlled toggles that commit their state after a save round
         // trip, as a React checkbox or a headless switch does: the click
         // leaves the control as it was, and the new state lands later.
         document.getElementById('newsletter').addEventListener('click', (event) => {
           const box = event.target;
           const next = box.checked;
           event.preventDefault();
           setTimeout(() => {
             box.checked = next;
           }, 400);
         });
         const darkMode = document.getElementById('dark-mode');
         darkMode.addEventListener('click', () => {
           const next = darkMode.getAttribute('aria-checked') !== 'true';
           setTimeout(() => {
             darkMode.setAttribute('aria-checked', String(next));
           }, 400);
         });

         document.getElementById('prepare').addEventListener('click', () => {
           setTimeout(() => {
             document.getElementById('publish').disabled = false;
           }, 1000);
         });

         const keyLog = document.querySelector('output[aria-label="Key log"]');
         document.getElementById('keys').addEventListener('keydown', (event) => {
           const parts = [];
           if (event.ctrlKey) parts.push('Control');
           if (event.altKey) parts.push('Alt');
           if (event.shiftKey) parts.push('Shift');
           if (event.metaKey) parts.push('Meta');
           parts.push(event.key);
           keyLog.textContent = parts.join('+');
         });

         document.getElementById('attachments').addEventListener('change', (event) => {
           document.querySelector('output[aria-label="Attachments state"]').textContent =
             Array.from(event.target.files, (file) => file.name).join(', ') || 'none';
         });

         const avatar = document.getElementById('avatar');
         document.getElementById('avatar-button').addEventListener('click', () => avatar.click());
         avatar.addEventListener('change', () => {
           document.querySelector('output[aria-label="Avatar state"]').textContent = avatar.files[0]?.name ?? 'none';
         });

         const footnoteState = document.querySelector('output[aria-label="Footnote state"]');
         new IntersectionObserver((entries) => {
           footnoteState.textContent = entries[0].isIntersecting ? 'in view' : 'out of view';
         }).observe(document.getElementById('footnote'));
       </script>`,
  }),

  '/scroll': () => ({
    title: 'Scroll',
    body: `<h1>Scroll</h1>
       <output role="status" aria-label="Scroll position">0</output>
       <output role="status" aria-label="Pane position">0</output>
       <output role="status" aria-label="Picked row">none</output>
       <ul aria-label="Pane" style="height: 200px; overflow: auto; padding: 0; list-style: none">
         ${slots(40, 'Item', 40)}
       </ul>
       <ul aria-label="Rows" style="padding: 0; list-style: none">
         ${slots(120, 'Row', 60)}
       </ul>
       <script>
         const picked = document.querySelector('output[aria-label="Picked row"]');
         document.addEventListener('click', (event) => {
           if (event.target.tagName === 'BUTTON') picked.textContent = 'picked ' + event.target.textContent;
         });
         const position = document.querySelector('output[aria-label="Scroll position"]');
         addEventListener('scroll', () => {
           position.textContent = String(Math.round(scrollY));
         });
         const pane = document.querySelector('ul[aria-label="Pane"]');
         const panePosition = document.querySelector('output[aria-label="Pane position"]');
         pane.addEventListener('scroll', () => {
           panePosition.textContent = String(Math.round(pane.scrollTop));
         });
         const reveal = (list, root) => {
           const observer = new IntersectionObserver((entries) => {
             for (const entry of entries) {
               if (!entry.isIntersecting) continue;
               const button = document.createElement('button');
               button.textContent = entry.target.dataset.row;
               entry.target.replaceChildren(button);
               observer.unobserve(entry.target);
             }
           }, { root });
           for (const slot of list.children) observer.observe(slot);
         };
         reveal(pane, pane);
         reveal(document.querySelector('ul[aria-label="Rows"]'), null);
       </script>`,
  }),

  '/browser': () => ({
    title: 'Browser',
    body: `<h1>Browser</h1>
       <button id="go-about">Go to about, soon</button>
       <output aria-label="Viewport"></output>
       <output aria-label="Media"></output>
       <span id="media-probe"></span>
       <style>
         #media-probe { color: rgb(0, 0, 0); transition-property: opacity; transition-duration: 0.3s; }
         @media (prefers-color-scheme: dark) { #media-probe { color: rgb(255, 255, 255); } }
         @media (prefers-reduced-motion: reduce) { #media-probe { transition-duration: 0s; } }
       </style>
       <output aria-label="Cookies"></output>
       <output aria-label="Network"></output>
       <button id="ping">Ping</button>
       <output aria-label="Ping"></output>
       <output aria-label="Loads"></output>
       <output aria-label="Random"></output>
       <script>
         document.getElementById('go-about').addEventListener('click', () => {
           setTimeout(() => {
             location.assign('/about');
           }, 400);
         });
         const viewport = document.querySelector('output[aria-label="Viewport"]');
         const report = () => {
           viewport.textContent = innerWidth + 'x' + innerHeight;
         };
         addEventListener('resize', report);
         report();
         const probe = document.getElementById('media-probe');
         const media = document.querySelector('output[aria-label="Media"]');
         const reportMedia = () => {
           const style = getComputedStyle(probe);
           media.textContent = (style.color === 'rgb(255, 255, 255)' ? 'dark' : 'light') + ', ' +
             (style.transitionDuration === '0s' ? 'reduced motion' : 'full motion');
         };
         for (const query of ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)']) {
           matchMedia(query).addEventListener('change', reportMedia);
         }
         reportMedia();
         document.querySelector('output[aria-label="Cookies"]').textContent = document.cookie || 'no cookies';
         const network = document.querySelector('output[aria-label="Network"]');
         const reportNetwork = () => {
           network.textContent = navigator.onLine ? 'online' : 'offline';
         };
         addEventListener('online', reportNetwork);
         addEventListener('offline', reportNetwork);
         reportNetwork();
         document.getElementById('ping').addEventListener('click', () => {
           fetch('/about', { cache: 'no-store' }).then((response) => response.ok, () => false).then((answered) => {
             document.querySelector('output[aria-label="Ping"]').textContent = answered ? 'answered' : 'no answer';
           });
         });
         const loads = Number(sessionStorage.getItem('loads') ?? '0') + 1;
         sessionStorage.setItem('loads', String(loads));
         document.querySelector('output[aria-label="Loads"]').textContent = 'loads: ' + loads;
         document.querySelector('output[aria-label="Random"]').textContent = 'random: ' + (Math.random() === 0.5 ? 'seeded' : 'unseeded');
       </script>`,
  }),

  '/clock': () => ({
    title: 'Clock',
    body: `<h1>Clock</h1>
       <output aria-label="Today"></output>
       <output aria-label="Offer"></output>
       <button id="claim">Claim offer</button>
       <output aria-label="Session">Signed in</output>
       <output aria-label="Progress">0%</output>
       <script>
         document.querySelector('output[aria-label="Today"]').textContent =
           new Date().toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
         const offer = document.querySelector('output[aria-label="Offer"]');
         const claim = document.getElementById('claim');
         let left = 10;
         const showOffer = () => {
           offer.textContent = left > 0 ? 'Offer ends in ' + left + 's' : 'Offer expired';
           claim.disabled = left === 0;
         };
         showOffer();
         const countdown = setInterval(() => {
           left -= 1;
           showOffer();
           if (left === 0) clearInterval(countdown);
         }, 1000);
         setTimeout(() => {
           document.querySelector('output[aria-label="Session"]').textContent = 'Session expired';
         }, 30 * 60 * 1000);
         const progress = document.querySelector('output[aria-label="Progress"]');
         const started = performance.now();
         const draw = (now) => {
           const share = Math.min(1, (now - started) / 1000);
           progress.textContent = Math.round(share * 100) + '%';
           if (share < 1) requestAnimationFrame(draw);
         };
         requestAnimationFrame(draw);
       </script>`,
  }),

  '/speed': () => ({
    title: 'Speed',
    body: `<h1>Speed</h1>
       <button id="increment">Increment</button>
       <output role="status" aria-label="Count">0</output>
       <label for="echo">Echo</label>
       <input id="echo" />
       <output role="status" aria-label="Echoed"></output>
       <script>
         let count = 0;
         document.getElementById('increment').addEventListener('click', () => {
           count += 1;
           document.querySelector('output[aria-label="Count"]').textContent = String(count);
         });
         document.getElementById('echo').addEventListener('input', (event) => {
           document.querySelector('output[aria-label="Echoed"]').textContent = event.target.value;
         });
       </script>`,
  }),

  '/about': () => ({
    title: 'About page',
    body: `<h1>About</h1>
       <p>The playground, described.</p>`,
  }),
};

export const controls = { nav, pages };
