/** Every value of a directive in a systemd unit, in order. */
export const values = (unit: string, name: string): string[] =>
  unit.split("\n").flatMap((line) => (line.startsWith(`${name}=`) ? [line.slice(name.length + 1).trim()] : []));
