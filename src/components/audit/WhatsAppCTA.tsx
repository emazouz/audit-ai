import { button } from "./types";

// phone: international format, digits only
export function WhatsAppCTA({ phone }: { phone: string }) {
  return (
    <a href={`https://wa.me/${phone}?text=SITE`} target="_blank" rel="noopener noreferrer"
      className={`inline-block ${button}`}>
      Message us on WhatsApp
    </a>
  );
}
