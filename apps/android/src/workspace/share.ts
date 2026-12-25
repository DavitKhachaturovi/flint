import { linkTitle } from '@flint/core/links';

export const LINK = /https?:\/\/[^\s<>]+/;

/** What was shared, as a task: a title to edit, the rest for its notes (MOB-03). */
export function readShare(shared: { readonly text: string; readonly subject: string }): {
  readonly title: string;
  readonly notes: string;
} {
  const text = shared.text.trim();
  const link = LINK.exec(text)?.[0];
  if (link && text === link)
    return { title: shared.subject.trim() || linkTitle(link, []), notes: link };
  const [first = '', ...rest] = text.split(/\r?\n/);
  const words = first.trim();
  // A page shared as "Title https://…": the link goes into the notes, the title stays.
  if (link && words.includes(link))
    return {
      title: words.replace(link, '').trim() || shared.subject.trim() || linkTitle(link, []),
      notes: [link, ...rest].join('\n').trim(),
    };
  if (words.length > 140)
    return { title: shared.subject.trim() || `${words.slice(0, 80).trim()}…`, notes: text };
  return { title: words || shared.subject.trim(), notes: rest.join('\n').trim() };
}
