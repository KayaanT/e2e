export function isOkStatus(status: number): boolean {
  return status >= 200 && status <= 299;
}
