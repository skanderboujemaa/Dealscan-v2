// Phase 10 : carré violet avec le D blanc, « DealScan » et la feuille d'érable (dessinés en code).
import { LogoSquare, MapleLeaf } from "./brand-d";

export function LogoMark({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <span className={`inline-flex ${className}`}>
      <LogoSquare size={40} />
    </span>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoSquare size={40} />
      <span className="flex items-center gap-1.5">
        <span className="text-[21px] font-bold leading-none tracking-tight text-foreground">
          DealScan
        </span>
        <MapleLeaf size={22} />
      </span>
    </span>
  );
}
