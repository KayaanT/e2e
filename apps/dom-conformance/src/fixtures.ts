/**
 * The pages every intake reads: the web engine's cross-check pages, and the
 * frame pages below. None of the cross-check pages has a frame a read enters,
 * and frames are where the engines' readers and projections were written
 * apart, so these cover what those leave out.
 */

import { FIXTURE_PAGES, type FixturePage } from '../../../packages/web/tests/crosscheck/fixtures.ts';

const FRAME_PAGES: readonly FixturePage[] = [
  {
    name: 'frame with a border and padding',
    html: `
      <h1>Outside</h1>
      <iframe title="Offers" style="width:300px;height:120px;border:3px solid;padding:5px"
        srcdoc="<h2>Inside</h2><button>Accept</button><a href='/terms'>Terms</a>"></iframe>
    `,
  },
  {
    name: 'nested, hidden, off-site, and overflowing frames',
    html: `
      <iframe title="Outer" style="width:400px;height:200px"
        srcdoc="<p>Outer text</p><iframe title='Inner' style='width:200px;height:80px' srcdoc='<button>Deep</button>'></iframe>"></iframe>
      <iframe title="Hidden" style="visibility:hidden;width:100px;height:50px" srcdoc="<button>Unseen</button>"></iframe>
      <iframe title="Elsewhere" style="width:100px;height:50px" src="data:text/html,<button>Opaque</button>"></iframe>
      <iframe title="Overflowing" style="width:120px;height:40px"
        srcdoc="<button style='width:400px;height:200px;border:4px solid'>Wide</button>"></iframe>
    `,
  },
  {
    name: 'frame in a shadow root',
    html: `
      <div id="frame-host"></div>
      <script>
        document.getElementById('frame-host').attachShadow({ mode: 'open' }).innerHTML =
          '<iframe title="Shadowed" style="width:200px;height:60px" srcdoc="<button>In a shadow frame</button>"></iframe>';
      </script>
    `,
  },
];

export const PAGES: readonly FixturePage[] = [...FIXTURE_PAGES, ...FRAME_PAGES];
