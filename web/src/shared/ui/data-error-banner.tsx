import "./data-error-banner.css";

/** `action` names what the button does: a retry, or opening the page again. */
export function DataErrorBanner({
  message,
  action = "再読み込み",
  onReload,
}: {
  message: string;
  action?: string;
  onReload(): void;
}) {
  return (
    <div className="data-error-banner" role="alert">
      <p>{message}</p>
      <button type="button" onClick={onReload}>
        {action}
      </button>
    </div>
  );
}
