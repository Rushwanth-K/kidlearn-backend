// owner.js — the platform owner's panel: log in, approve or reject schools, activate or disable creators.
// The owner login is NOT in the database: OWNER_EMAIL and OWNER_PASSWORD_HASH are environment variables.

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../database');
const { requireOwner } = require('../middleware/auth');

const SCHOOL_STATUSES = ['pending', 'approved', 'rejected'];
const CREATOR_STATUSES = ['pending', 'active', 'disabled'];

// Failed-login limit: after 10 failures in 15 minutes, owner login is paused until the window passes.
// (Counted for the whole server, not per visitor. It resets when the server restarts.)
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
let failures = [];

function recentFailures() {
  const cutoff = Date.now() - WINDOW_MS;
  failures = failures.filter(t => t > cutoff);
  return failures.length;
}

// POST /api/owner/login
router.post('/login', async (req, res) => {
  try {
    const ownerEmail = (process.env.OWNER_EMAIL || '').trim().toLowerCase();
    const ownerHash = process.env.OWNER_PASSWORD_HASH || '';
    if (!ownerEmail || !ownerHash) {
      return res.status(503).json({ error: 'Owner login is not set up on the server' });
    }
    if (recentFailures() >= MAX_FAILURES) {
      return res.status(429).json({ error: 'Too many failed attempts. Please try again in 15 minutes.' });
    }

    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const password = String((req.body || {}).password || '');

    // Always check the password, so a wrong email takes as long as a wrong password
    const passwordOk = await bcrypt.compare(password, ownerHash);
    if (email !== ownerEmail || !passwordOk) {
      failures.push(Date.now());
      return res.status(401).json({ error: 'Wrong email or password' });
    }

    const token = jwt.sign(
      { owner: true, role: 'owner', email: ownerEmail },
      process.env.JWT_SECRET,
      { expiresIn: '12h' }
    );
    res.json({ message: 'Login successful', token: token });
  } catch (error) {
    console.log('OWNER LOGIN ERROR:', error.message);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// GET /api/owner/summary — how many schools and creators are waiting (for the tab badges)
router.get('/summary', requireOwner, async (req, res) => {
  try {
    const [[schools]] = await db.query("SELECT COUNT(*) AS n FROM schools WHERE status = 'pending'");
    const [[creators]] = await db.query("SELECT COUNT(*) AS n FROM content_creators WHERE status = 'pending'");
    res.json({ pending_schools: schools.n, pending_creators: creators.n });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/owner/schools?status=pending|approved|rejected (no status = all)
router.get('/schools', requireOwner, async (req, res) => {
  try {
    const status = String(req.query.status || '').trim();
    if (status && !SCHOOL_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const params = [];
    let where = '';
    if (status) {
      where = 'WHERE s.status = ?';
      params.push(status);
    }

    const [schools] = await db.query(
      `SELECT s.id, s.school_id, s.status, s.school_name, s.address, s.city, s.state, s.pincode,
              s.contact_phone, s.standard_from, s.standard_to, s.board, s.medium,
              s.reject_reason, s.reviewed_at, s.created_at,
              (SELECT t.name FROM teachers t WHERE t.school_id = s.school_id AND t.role = 'admin' ORDER BY t.id LIMIT 1) AS admin_name,
              (SELECT t.email FROM teachers t WHERE t.school_id = s.school_id AND t.role = 'admin' ORDER BY t.id LIMIT 1) AS admin_email
       FROM schools s
       ${where}
       ORDER BY s.created_at DESC`,
      params
    );
    res.json(schools);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/owner/schools/:id/status — { status: 'approved'|'rejected'|'pending', reason? }
router.put('/schools/:id/status', requireOwner, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const status = String((req.body || {}).status || '').trim();
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid school' });
    }
    if (!SCHOOL_STATUSES.includes(status)) {
      return res.status(400).json({ error: "Status must be 'pending', 'approved' or 'rejected'" });
    }

    // The reason is kept only for a rejection
    const reason = status === 'rejected'
      ? (String((req.body || {}).reason || '').trim().replace(/\s+/g, ' ').slice(0, 255) || null)
      : null;

    const [found] = await db.query('SELECT id FROM schools WHERE id = ?', [id]);
    if (found.length === 0) {
      return res.status(404).json({ error: 'School not found' });
    }

    await db.query(
      `UPDATE schools
       SET status = ?, reject_reason = ?, reviewed_at = IF(? = 'pending', NULL, NOW())
       WHERE id = ?`,
      [status, reason, status, id]
    );

    res.json({ message: 'School updated', id: id, status: status });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/owner/creators?status=pending|active|disabled (no status = all)
router.get('/creators', requireOwner, async (req, res) => {
  try {
    const status = String(req.query.status || '').trim();
    if (status && !CREATOR_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const params = [];
    let where = '';
    if (status) {
      where = 'WHERE c.status = ?';
      params.push(status);
    }

    const [creators] = await db.query(
      `SELECT c.id, c.creator_name, c.name, c.email, c.status,
              (SELECT COUNT(*) FROM videos v WHERE v.creator_id = c.id) AS video_count
       FROM content_creators c
       ${where}
       ORDER BY c.id DESC`,
      params
    );
    res.json(creators);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/owner/creators/:id/status — { status: 'active'|'disabled'|'pending' }
router.put('/creators/:id/status', requireOwner, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const status = String((req.body || {}).status || '').trim();
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid creator' });
    }
    if (!CREATOR_STATUSES.includes(status)) {
      return res.status(400).json({ error: "Status must be 'pending', 'active' or 'disabled'" });
    }

    const [found] = await db.query('SELECT id FROM content_creators WHERE id = ?', [id]);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Creator not found' });
    }

    await db.query('UPDATE content_creators SET status = ? WHERE id = ?', [status, id]);

    res.json({ message: 'Creator updated', id: id, status: status });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;