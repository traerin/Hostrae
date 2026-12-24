// Chiffrement des valeurs sensibles stockées dans la base (variables d'environnement, mots de passe des bases des sites).
// AES-256-GCM ; la clé est un fichier à part (FICHIERS_DIR/.cles/secrets.cle, 0600), créé au premier démarrage :
// une copie de la base seule ne livre aucun secret. Perdre ce fichier rend les valeurs illisibles (à ressaisir).
import { tr } from './langue.js';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

let cle: Buffer | null = null;
const fichierCle = () => path.join(config.dossierFichiers, '.cles', 'secrets.cle');

export async function preparerSecrets(): Promise<void> {
  await mkdir(path.dirname(fichierCle()), { recursive: true, mode: 0o700 });
  try {
    cle = Buffer.from((await readFile(fichierCle(), 'utf8')).trim(), 'base64');
  } catch {
    cle = randomBytes(32);
    await writeFile(fichierCle(), cle.toString('base64'), { mode: 0o600, flag: 'wx' }).catch(async () => {
      cle = Buffer.from((await readFile(fichierCle(), 'utf8')).trim(), 'base64'); // créé entre-temps
    });
  }
  await chmod(fichierCle(), 0o600).catch(() => {});
  if (cle.length !== 32) throw new Error(`Invalid encryption key: ${fichierCle()}`);
}

function laCle(): Buffer {
  if (!cle) throw new Error('Secrets not ready');
  return cle;
}

// « v1:<iv>:<étiquette>:<chiffré> », en base64.
export function chiffrer(texte: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', laCle(), iv);
  const chiffre = Buffer.concat([c.update(texte, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), chiffre.toString('base64')].join(':');
}

export function dechiffrer(valeur: string): string {
  const [v, iv, etiquette, chiffre] = valeur.split(':');
  if (v !== 'v1' || !iv || !etiquette || chiffre === undefined) throw new Error(tr('variables.unreadable_encrypted_value'));
  const d = createDecipheriv('aes-256-gcm', laCle(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(etiquette, 'base64'));
  return Buffer.concat([d.update(Buffer.from(chiffre, 'base64')), d.final()]).toString('utf8');
}

// Mot de passe aléatoire sans caractère gênant dans une URL, un fichier .env ou du SQL.
export function motDePasseAleatoire(longueur = 32): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const octets = randomBytes(longueur * 3);
  let r = '';
  for (const o of octets) { if (o < 224) r += alphabet[o % alphabet.length]; if (r.length === longueur) break; } // 224 = 4 × 56 : tirage équiprobable
  return r;
}
