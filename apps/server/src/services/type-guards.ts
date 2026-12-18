export function isString<T>(value: T): value is T & string {
  return Object.prototype.toString.call(value) === "[object String]";
}

/** The `code` of a Node.js system error, such as `ENOENT`. */
export function getNodeErrorCode<T>(error: T): string | undefined {
  if (!(error instanceof Error && "code" in error)) {
    return;
  }

  const code = error.code;

  return isString(code) ? code : undefined;
}
