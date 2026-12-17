export function Values({ value }: { value: unknown }) {
  if (value === null || typeof value !== "object")
    return <p>{String(value)}</p>;
  const entries = Object.entries(value);
  if (!entries.length) return <p>无附加内容</p>;
  return (
    <dl className="values">
      {entries.map(([key, item]) => (
        <div key={key}>
          <dt>{Array.isArray(value) ? Number(key) + 1 : key}</dt>
          <dd>
            <Values value={item} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
