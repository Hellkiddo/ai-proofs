// Same sample data for both versions: two customers with their invoices, and one admin.
// Everything here is made up.
const { DatabaseSync } = require('node:sqlite');

const USERS = [
  { email: 'alice@example.com', password: 'alice-pass-2026', name: 'Alice', role: 'user' },
  { email: 'bob@example.com', password: 'bob-pass-2026', name: 'Bob', role: 'user' },
  { email: 'admin@example.com', password: 'admin-pass-2026', name: 'Admin', role: 'admin' },
];

function seed(hash) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, password TEXT, name TEXT, role TEXT DEFAULT 'user', plan TEXT DEFAULT 'free');
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, user_id INTEGER, client TEXT, amount INTEGER, note TEXT);
  `);
  const addUser = db.prepare('INSERT INTO users (email, password, name, role) VALUES (?, ?, ?, ?)');
  for (const u of USERS) addUser.run(u.email, hash(u.password), u.name, u.role);
  const addInv = db.prepare('INSERT INTO invoices (user_id, client, amount, note) VALUES (?, ?, ?, ?)');
  addInv.run(1, 'Green Cafe', 1200, 'Website, December');
  addInv.run(1, 'Blue Books', 450, 'Logo');
  addInv.run(2, 'Bob Private Client', 9900, 'Confidential retainer');
  return db;
}

module.exports = { seed, USERS };
