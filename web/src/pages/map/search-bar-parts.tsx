import { Search } from "lucide-react";
import { Logo } from "../../shared/ui/logo";

/** What the bar's entry says while nothing is searched for. */
export const SEARCH_ENTRY_LABEL = "自治体・施設・番号で検索";

export function BarLogo() {
  return (
    <a className="logo-link" href="/about" aria-label="このサイトについて">
      <Logo size={24} />
    </a>
  );
}

export function EntryContent({ text }: { text: string }) {
  return (
    <>
      <Search size={20} aria-hidden="true" />
      <span>{text}</span>
    </>
  );
}
