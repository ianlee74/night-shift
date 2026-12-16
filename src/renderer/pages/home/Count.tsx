/** A count cell's number: a dim gray 0 when nothing happened, the number in normal text otherwise. */
export function Count({ n }: { n: number }) {
  return n === 0 ? <span className="dim">0</span> : <>{n}</>;
}
