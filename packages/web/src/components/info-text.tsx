// Consent and information text as NMBM write it: a blank line starts a
// paragraph, and lines starting "- " are a list. Plain text throughout —
// nothing typed in the builder is ever read as HTML.
export function IntakeText({ text, className = "" }: { text: string; className?: string }) {
  const blocks = text.split(/\n\s*\n/).map((b) => b.split("\n"));
  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      {blocks.map((lines, i) => {
        const bullets = lines.filter((l) => /^\s*[-•]\s+/.test(l));
        if (bullets.length > 0 && bullets.length === lines.filter((l) => l.trim()).length) {
          return (
            <ul key={i} className="ml-5 list-disc">
              {bullets.map((l, j) => (
                <li key={j}>{l.replace(/^\s*[-•]\s+/, "")}</li>
              ))}
            </ul>
          );
        }
        // A paragraph that leads into a list: "I understand that:" then
        // the points.
        const firstBullet = lines.findIndex((l) => /^\s*[-•]\s+/.test(l));
        if (firstBullet > 0) {
          return (
            <div key={i}>
              <p>{lines.slice(0, firstBullet).join(" ")}</p>
              <ul className="ml-5 mt-1 list-disc">
                {lines.slice(firstBullet).map((l, j) => (
                  <li key={j}>{l.replace(/^\s*[-•]\s+/, "")}</li>
                ))}
              </ul>
            </div>
          );
        }
        return <p key={i}>{lines.join(" ")}</p>;
      })}
    </div>
  );
}

// Information on a form or an intake: text to read, set apart from the
// questions around it, with nothing to answer.
export function InfoBlock({ title, text }: { title: string; text: string | null }) {
  return (
    <div className="nmbm-alert nmbm-alert--info text-sm">
      <div>
        <p className="font-medium text-ds-ink">{title}</p>
        {text && <IntakeText text={text} className="mt-1" />}
      </div>
    </div>
  );
}
