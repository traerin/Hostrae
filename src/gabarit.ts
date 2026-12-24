// Habillage des e-mails (livraison 029). Un message est décrit une fois ; il part en texte simple et en HTML.
// HTML volontairement ancien (tableaux, styles en ligne) : c'est ce que toutes les messageries comprennent. Aucune image distante :
// rien à débloquer, et l'ouverture du message n'est signalée à personne. Le logo est dessiné avec des cellules colorées.
export interface Message {
  titre: string;
  corps: string[];
  points?: { titre: string; detail?: string | null; lien?: string; bon?: boolean }[];
  bouton?: { texte: string; lien: string };
  suite?: string; // après les points, juste avant le bouton
  notes?: string[];
  pied: string;
}

const e = (x: string): string => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const lignes = (x: string): string => e(x).replace(/\r?\n/g, '<br>');
const lienSur = (x: string): string => (/^https?:\/\//.test(x) ? e(x) : '#');

export function enTexte(m: Message): string {
  return [
    m.titre,
    ...m.corps,
    ...(m.points ?? []).map((p) => [`- ${p.titre}`, p.detail && `  ${p.detail}`, p.lien && `  ${p.lien}`].filter(Boolean).join('\n')),
    m.suite,
    m.bouton && `${m.bouton.texte}\n${m.bouton.lien}`,
    ...(m.notes ?? []),
    `--\n${m.pied}`
  ].filter(Boolean).join('\n\n') + '\n';
}

const POLICE = "font-family:'Schibsted Grotesk',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const LOGO = '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="l" width="26" height="34" align="center" valign="top" bgcolor="#101214" style="width:26px;height:34px;background:#101214;border-radius:6px;padding:4px 0 0;font-size:0;line-height:0">'
  + '<div style="width:18px;height:13px;background:#ff6a2b;border-radius:4px;margin:0 auto;font-size:0;line-height:0">&nbsp;</div><div style="width:5px;height:5px;background:#4dff9a;border-radius:3px;margin:5px auto 0;font-size:0;line-height:0">&nbsp;</div></td></tr></table>';

export function enHtml(m: Message, code: string): string {
  const p = (x: string) => `<p class="t" style="margin:0 0 16px;font-size:16px;line-height:1.55;color:#101214">${lignes(x)}</p>`;
  const points = (m.points ?? []).map((x) => `<tr><td class="c" bgcolor="#e6e9e4" style="background:#e6e9e4;border-radius:10px;border-left:5px solid ${x.bon ? '#0f7350' : '#ff6a2b'};padding:12px 16px">`
    + `<p class="t" style="margin:0;font-size:16px;line-height:1.45;font-weight:600;color:#101214">${lignes(x.titre)}</p>`
    + (x.detail ? `<p class="d" style="margin:4px 0 0;font-size:14px;line-height:1.5;color:#565c56">${lignes(x.detail)}</p>` : '')
    + (x.lien ? `<p style="margin:6px 0 0;font-size:14px;line-height:1.5"><a class="a" href="${lienSur(x.lien)}" style="color:#2a47d6;word-break:break-all">${e(x.lien)}</a></p>` : '')
    + '</td></tr><tr><td height="10" style="height:10px;font-size:0;line-height:0">&nbsp;</td></tr>').join('');
  const bouton = m.bouton ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px"><tr><td align="center" bgcolor="#ff6a2b" style="background:#ff6a2b;border-radius:11px;border-bottom:4px solid #d1551f">`
    + `<a href="${lienSur(m.bouton.lien)}" style="display:inline-block;padding:13px 24px 11px;font-size:16px;font-weight:600;color:#101214;text-decoration:none">${e(m.bouton.texte)}</a></td></tr></table>`
    + `<p class="d" style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#565c56"><a class="a" href="${lienSur(m.bouton.lien)}" style="color:#2a47d6;word-break:break-all">${e(m.bouton.lien)}</a></p>` : '';
  const notes = (m.notes ?? []).map((x) => `<p class="d" style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#565c56">${lignes(x)}</p>`).join('');
  return `<!DOCTYPE html>
<html lang="${e(code)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${e(m.titre)}</title>
<style>:root{color-scheme:light dark}@media(prefers-color-scheme:dark){.f{background:#17191c!important}.k{background:#222528!important}.c{background:#33373b!important}.l{background:#3b4045!important}.t{color:#f3f5f1!important}.d{color:#b4bab3!important}.a{color:#9db0ff!important}}@media(max-width:480px){.k{padding:24px 20px!important}}</style></head>
<body class="f" style="margin:0;padding:0;background:#eef0ec">
<div style="display:none;max-height:0;overflow:hidden;font-size:0;line-height:0">${e((m.corps[0] ?? '').slice(0, 140))}</div>
<table role="presentation" class="f" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eef0ec" style="background:#eef0ec;${POLICE}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;text-align:left">
<tr><td style="padding:0 4px 18px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td>${LOGO}</td><td class="t" style="padding-left:11px;font-size:20px;font-weight:700;color:#101214">Hostrae</td></tr></table></td></tr>
<tr><td class="k" bgcolor="#ffffff" style="background:#ffffff;border-radius:16px;padding:32px 32px 22px">
<h1 class="t" style="margin:0 0 18px;font-size:24px;line-height:1.25;font-weight:700;color:#101214">${lignes(m.titre)}</h1>
${m.corps.map(p).join('\n')}
${points ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 8px">${points}</table>` : ''}
${m.suite ? p(m.suite) : ''}${bouton}${notes}
</td></tr>
<tr><td class="d" style="padding:16px 4px 0;font-size:13px;line-height:1.5;color:#565c56">${lignes(m.pied)}</td></tr>
</table></td></tr></table></body></html>
`;
}
