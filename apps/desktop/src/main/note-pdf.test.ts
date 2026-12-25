import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
const { notePage, pdfName } = await import('./note-pdf.js');

/** The page's body, after its title. */
const body = (text: string): string =>
  notePage('Plan', text)
    .replace(/^.*?<\/h1>/s, '')
    .replace('</body></html>', '');

describe('a note as a PDF page (DATA-05, D-198)', () => {
  it('has the name as its title and the text rendered, raw HTML as text', () => {
    const page = notePage('Q1 <plan>', '# Goals\n\nShip **it** <script>alert(1)</script>');
    expect(page).toContain('<h1 class="title">Q1 &#60;plan&#62;</h1>');
    expect(page).toContain('<h1>Goals</h1>');
    expect(page).toContain('<strong>it</strong>');
    expect(page).not.toContain('<script');
    expect(page).toContain("default-src 'none'");
  });

  it('draws checklists as boxes and leaves Flint’s own fields out', () => {
    const html = body('- [ ] Write [id:: ab12] [priority:: high]\n- [x] Send\n- plain');
    expect(html).toContain('<li class="todo"><span class="box"></span>Write</li>');
    expect(html).toContain('<li class="todo done"><span class="box"></span>Send</li>');
    expect(html).toContain('<li>plain</li>');
    expect(html).not.toContain('::');
  });

  it('shows pictures from the Flint folder and linked ones; a video is its name', () => {
    const html = body(
      '![shot](attachments/a.png)\n\n![](file:///C:/big/b.png)\n\n![](attachments/clip.mp4)',
    );
    expect(html).toContain('src="app://media/attachments/a.png"');
    expect(html).toContain('<img src="app://linked/C%3A%2Fbig%2Fb.png"');
    expect(html).toContain('<em>clip.mp4</em>');
  });

  it('suggests a file name Windows takes', () => {
    expect(pdfName('Plan')).toBe('Plan.pdf');
    expect(pdfName('Quick note 15:30 / a?')).toBe('Quick note 15-30 - a-.pdf');
    expect(pdfName('...')).toBe('Note.pdf');
  });
});
