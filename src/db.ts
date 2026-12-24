import mysql from 'mysql2/promise';
import { config } from './config.js';

export const db = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 5,
  multipleStatements: false,
  charset: 'utf8mb4'
});

// Attend que la base réponde (au démarrage, MariaDB peut être encore en route).
export async function attendreBase(essais = 30): Promise<void> {
  for (let i = 1; i <= essais; i++) {
    try {
      await db.query('SELECT 1');
      return;
    } catch (err) {
      if (i === essais) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
