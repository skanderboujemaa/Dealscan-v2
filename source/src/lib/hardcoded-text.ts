import ts from "typescript";

/**
 * Finds user-facing text written directly in a component or route instead of the FR/EN
 * dictionaries (src/locales). Used by src/test/i18n-hardcoded.test.ts.
 * Technical strings (class names, keys, URLs, codes, meta values) are ignored.
 */
export const BRAND = new Set(["DealScan", "Deal", "Scan", "Wallet", "Google", "CAD", "UTC", "PDF", "OCR", "FR", "EN", "OK", "Cost", "Control", "Center"]);

/** Attributes whose value is never shown to the user. */
const TECH_ATTRS = /^(className|class|style|type|href|to|id|name|role|rel|target|key|inputMode|autoComplete|accept|capture|method|variant|size|side|align|lang|htmlFor|src|form|pattern|data-.*|aria-(hidden|live|controls|describedby|labelledby|current|expanded|pressed|haspopup))$/;
/** Calls whose string arguments are keys, class names or codes. */
const TECH_CALLS = /^(t|tn|code|translate|translateCode|pageTitle|hasMessage|pluralKey|cn|clsx|cva|twMerge|useLocale|createFileRoute|createServerFn|queryOptions|getRequestHeader|setResponseHeader|startsWith|endsWith|includes|split|replace|replaceAll|join|padStart|toLocaleString|toLocaleLowerCase|localeCompare|matchMedia|querySelector|getElementById|addEventListener|removeEventListener|setAttribute|getItem|setItem|removeItem|from|select|eq|neq|in|is|order|rpc|channel|on|invoke|fetch|redirect|navigate|Error|TypeError|RangeError|require|log|warn|error|info|debug|assert|test|match|search|toFixed|toString|slice|Date|NumberFormat|DateTimeFormat|PluralRules|URL|RegExp|Set|Map)$/;
const TECH_PROPS = /^(className|queryKey|mutationKey|to|href|path|id|key|name|type|variant|tone|icon|charSet|rel|property|content|status|code|kind|mode|method|accept|unit|currency|style|dateStyle|timeStyle|timeZone|format|locale|staleTime)$/;

export interface HardcodedText {
  line: number;
  text: string;
}

export function looksLikeText(raw: string): boolean {
  const s = raw.replace(/\s+/g, " ").trim();
  if (!/\p{L}{2,}/u.test(s)) return false;
  if (/^[a-z0-9_.:/#?&=%@+-]+$/i.test(s) && !/\s/.test(s) && !/[À-ÿ]/.test(s) && !/^[A-ZÀ-Ý][a-zà-ÿ]{2,}$/.test(s)) return false;
  if (/^(https?:|mailto:|tel:|\/|#|\.|--)/.test(s)) return false;
  // Tailwind / CSS class lists and similar token soups.
  if (/^[\w:/[\](),.%#&>~*!-]+( [\w:/[\](),.%#&>~*!-]+)*$/.test(s) && /[-:[]/.test(s) && !/[À-ÿ]/.test(s)) return false;
  const words = s.match(/[\p{L}][\p{L}'’-]*/gu) ?? [];
  return words.some((w) => !BRAND.has(w));
}

function techContext(node: ts.Node): boolean {
  for (let n: ts.Node = node, p = node.parent; p; n = p, p = p.parent) {
    if ((ts.isExpressionStatement(p) && ts.isSourceFile(p.parent)) || ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p) || ts.isTypeNode(p)) return true;
    if (ts.isJsxAttribute(p)) return TECH_ATTRS.test(p.name.getText());
    if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
      const callee = p.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
      if (p.arguments?.includes(n as ts.Expression) && TECH_CALLS.test(name)) return true;
    }
    if (ts.isPropertyAssignment(p) && p.initializer === n) {
      const k = p.name.getText().replace(/["']/g, "");
      if (TECH_PROPS.test(k)) return true;
    }
    if (ts.isPropertyAssignment(p) && p.name === n) return true;
    if (ts.isElementAccessExpression(p) && p.argumentExpression === n) return true;
    if (ts.isBinaryExpression(p) && /^(===|!==|==|!=|in)$/.test(p.operatorToken.getText())) return true;
    if (ts.isCaseClause(p) && p.expression === n) return true;
    if (ts.isJsxExpression(p) || ts.isJsxElement(p) || ts.isBlock(p) || ts.isSourceFile(p)) return false;
  }
  return false;
}

export function findHardcodedText(source: string, fileName = "file.tsx"): HardcodedText[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: HardcodedText[] = [];
  const add = (node: ts.Node, text: string) => out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: text.replace(/\s+/g, " ").trim() });
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node) && looksLikeText(node.text)) add(node, node.text);
    else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && looksLikeText(node.text) && !techContext(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" ");
      if (looksLikeText(parts) && !techContext(node)) add(node, parts);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}
