/** Shows only the answer to the newest question: one that comes in after a newer question was asked is dropped. */
export function latest<T>() {
  let asked = 0;
  return {
    ask(answer: Promise<T>, show: (v: T) => void, failed: (e: Error) => void = () => {}) {
      const n = ++asked;
      return answer.then(
        (v) => void (n === asked && show(v)),
        (e: Error) => void (n === asked && failed(e)),
      );
    },
    /** Nothing asked so far is wanted any more. */
    drop() {
      asked++;
    },
  };
}
