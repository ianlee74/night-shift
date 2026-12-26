import { parseSearch, writeSearch, type Search } from "../../../shared/github-search.js";

/**
 * The search designer's own copy of a trigger's search. The query can only hold finished conditions,
 * so a label not picked yet, a date not chosen or a space just typed lives here until it can be written.
 */
export interface SearchModel {
  s: Search;
  /** The query this stands for. Any other one came from outside (undo, the text box, the Assistant) and is read afresh. */
  query: string;
}

export const modelOf = (query: string): SearchModel => ({ s: parseSearch(query), query });

export const follow = (m: SearchModel, query: string): SearchModel => (m.query === query ? m : modelOf(query));

/** The model after an edit. Its query stays the same text when all that changed can't be written yet. */
export function editSearch(m: SearchModel, next: Search): SearchModel {
  const query = writeSearch(next);
  return { s: next, query: query === writeSearch(m.s) ? m.query : query };
}
