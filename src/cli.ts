// Commandes d'administration, lancées dans le conteneur de l'API :
//   create-super-admin EMAIL NAME   (mot de passe lu sur l'entrée standard)
//   reset-password EMAIL            (mot de passe lu sur l'entrée standard ; ferme ses sessions)
//   has-super-admin -               (code 0 s'il y en a un)
// Les anciens noms français restent acceptés.
import { db } from './db.js';
import { hacherMotDePasse, MOT_DE_PASSE_MIN } from './auth.js';
import { journaliser } from './journal.js';
import { creerEspaceSiBesoin } from './espaces.js';

async function lireEntree(): Promise<string> {
  const morceaux: Buffer[] = [];
  for await (const m of process.stdin) morceaux.push(m as Buffer);
  return Buffer.concat(morceaux).toString('utf8').replace(/\r?\n$/, '');
}

async function main(): Promise<number> {
  const [commande, emailBrut, ...reste] = process.argv.slice(2);
  if (commande === 'has-super-admin') {
    const [l] = await db.query("SELECT 1 FROM utilisateurs WHERE role = 'super_admin' LIMIT 1");
    return (l as unknown[]).length ? 0 : 3;
  }
  const email = (emailBrut ?? '').trim().toLowerCase();
  if (!commande || !email || !email.includes('@')) {
    console.error('Usage: create-super-admin EMAIL NAME  |  reset-password EMAIL  (password on standard input)');
    return 1;
  }
  const mdp = await lireEntree();
  if (mdp.length < MOT_DE_PASSE_MIN) { console.error(`Password too short (${MOT_DE_PASSE_MIN} characters minimum)`); return 1; }

  if (['create-super-admin', 'creer-super-admin'].includes(commande)) {
    const nom = reste.join(' ').trim() || 'Super administrator';
    const [deja] = await db.query("SELECT email FROM utilisateurs WHERE role = 'super_admin'");
    if ((deja as unknown[]).length) { console.error('There is already a super administrator'); return 1; }
    const [r] = await db.query("INSERT INTO utilisateurs (email, nom, role, mot_de_passe) VALUES (?, ?, 'super_admin', ?)", [
      email, nom, await hacherMotDePasse(mdp)
    ]);
    await creerEspaceSiBesoin(db, (r as { insertId: number }).insertId, 'super_admin');
    await journaliser(null, 'super_admin_cree', email, 'ligne de commande');
    console.log(`Super administrator created: ${email}`);
    return 0;
  }
  if (['reset-password', 'reinitialiser-mot-de-passe'].includes(commande)) {
    const [res] = await db.query('UPDATE utilisateurs SET mot_de_passe = ? WHERE email = ?', [await hacherMotDePasse(mdp), email]);
    if (!(res as { affectedRows: number }).affectedRows) { console.error('User not found'); return 1; }
    await db.query('DELETE s FROM sessions s JOIN utilisateurs u ON u.id = s.utilisateur_id WHERE u.email = ?', [email]);
    await journaliser(null, 'mot_de_passe_reinitialise', email, 'ligne de commande');
    console.log(`Password changed for ${email}`);
    return 0;
  }
  console.error(`Unknown command: ${commande}`);
  return 1;
}

main().then((code) => db.end().then(() => process.exit(code)), (err) => { console.error(err); process.exit(1); });
