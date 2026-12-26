export interface Links {
  id: string;
  /** The edited memo as one growing MP3: plays on click, while it is still being made. */
  listen: string;
  listen_original: string;
  /** The card page with the sketch and transcript. */
  card: string;
}

export function briefLinks(base: string, id: string): Links {
  const card = `${base}/b/${id}`;
  return { id, listen: `${card}/edited.mp3`, listen_original: `${card}/original.mp3`, card };
}

/** The chat line: tappable Listen link (plus optional QTree link). The card link is not part of it. */
export const listenMarkdown = (l: Pick<Links, "listen">, qtreeUrl?: string): string =>
  qtreeUrl ? `[Listen](${l.listen}) \u00b7 [QTree](${qtreeUrl})` : `[Listen](${l.listen})`;

/** Plain text form, for `--format plain`. */
export const listenLines = (l: Pick<Links, "listen">, qtreeUrl?: string): string =>
  qtreeUrl ? `Listen: ${l.listen}\nQTree: ${qtreeUrl}` : `Listen: ${l.listen}`;
