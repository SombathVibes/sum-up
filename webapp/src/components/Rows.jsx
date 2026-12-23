// Settings lists: a titled card of rows. Each row says what it is and how it's
// set now (status), and opens its own page.

export function Rows({ title, children }) {
  return (
    <section>
      {title && <h2 className="rows-title">{title}</h2>}
      <div className="rows">{children}</div>
    </section>
  );
}

/** tone: 'ok' (set up), 'warn' (needs doing), 'bad', or none (off / plain). */
export function Row({ icon, title, status, tone = '', danger = false, disabled = false, onClick }) {
  return (
    <button type="button" className={`rows-item${danger ? ' danger' : ''}`} disabled={disabled} onClick={onClick}>
      <span className="rows-icon" aria-hidden="true">{icon}</span>
      <span className="grow">
        <span className="rows-name">{title}</span>
        {status && <span className={`rows-status ${tone || 'muted'}`}>{status}</span>}
      </span>
      <span className="muted" aria-hidden="true">›</span>
    </button>
  );
}

/** A page opened from a row: ← and its title on top. */
export function PageHead({ title, onBack }) {
  return (
    <div className="page-head">
      <button className="icon" onClick={onBack} aria-label="ត្រឡប់ក្រោយ">←</button>
      <strong className="grow">{title}</strong>
    </div>
  );
}
