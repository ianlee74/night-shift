/** Whether a pipeline's canvas checks what its code host is missing when it opens. */
export function checkOnOpen({ check, unreviewed }: { check?: boolean; unreviewed?: boolean }): boolean {
  return !!check || !!unreviewed;
}
