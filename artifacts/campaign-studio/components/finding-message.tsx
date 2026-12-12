/** Only explicit source findings are linkified; never render generated HTML. */
export function FindingMessage({ field, message }: { field: string; message: string }) {
  if (field !== "organization_source") return <>{message}</>;
  // A source title can itself be a URL. Split the title from the actual
  // destination rather than turning "https://title: https://url" into a path.
  const separator = message.lastIndexOf(": https://");
  const index = separator >= 0 ? separator + 2 : message.indexOf("https://");
  if (index < 0) return <>{message}</>;
  const url = message.slice(index).trim();
  try {
    if (new URL(url).protocol !== "https:") return <>{message}</>;
  } catch { return <>{message}</>; }
  return <>{message.slice(0, index)}<a href={url} target="_blank" rel="noopener noreferrer" className="btn-link">{url}</a></>;
}
