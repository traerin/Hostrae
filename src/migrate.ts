import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { db } from './db.js';

// Applique, dans l'ordre, les fichiers migrations/NNN_nom.sql pas encore appliqués.
// Chaque fichier contient des instructions séparées par une ligne « -- ; » ou par « ; » en fin de ligne.
const DOSSIER = path.resolve(process.cwd(), 'migrations');

function decouper(sql: string): string[] {
  return sql
    .split(/;\s*$/m)
    .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
    .filter((s) => s.length > 0);
}

export async function migrer(log: FastifyBaseLogger): Promise<number> {
  await db.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       nom VARCHAR(190) PRIMARY KEY,
       appliquee_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
  );
  const [lignes] = await db.query('SELECT nom FROM schema_migrations');
  const deja = new Set((lignes as { nom: string }[]).map((l) => l.nom));
  const fichiers = (await readdir(DOSSIER)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();

  let appliquees = 0;
  for (const fichier of fichiers) {
    if (deja.has(fichier)) continue;
    const instructions = decouper(await readFile(path.join(DOSSIER, fichier), 'utf8'));
    const conn = await db.getConnection();
    try {
      // MariaDB valide automatiquement les changements de structure (CREATE, ALTER) :
      // une migration doit donc rester petite et pouvoir être rejouée sans dégât (IF NOT EXISTS).
      for (const instr of instructions) await conn.query(instr);
      await conn.query('INSERT INTO schema_migrations (nom) VALUES (?)', [fichier]);
      appliquees++;
      log.info({ migration: fichier }, 'migration applied');
    } finally {
      conn.release();
    }
  }
  return appliquees;
}

export async function migrationsAppliquees(): Promise<number> {
  const [lignes] = await db.query('SELECT COUNT(*) AS n FROM schema_migrations');
  return Number((lignes as { n: number }[])[0].n);
}
