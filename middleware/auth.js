// auth.js — checks login tokens on protected routes.
// The person is looked up in the database on every request, so a disabled
// teacher or a changed role takes effect immediately.

const jwt = require('jsonwebtoken');
const db = require('../database');

function readToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

// ── TEACHERS AND SCHOOL ADMINS ──
async function requireTeacher(req, res, next) {
  try {
    const token = readToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Please log in' });
    }

    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch (e) {
      return res.status(401).json({ error: 'Session expired. Please log in again.' });
    }

    // Parent tokens have no teacherId, so they can never pass here
    if (!payload.teacherId) {
      return res.status(401).json({ error: 'Please log in as a teacher' });
    }

    const [rows] = await db.query(
      'SELECT id, name, email, school_id, role, status FROM teachers WHERE id = ?',
      [payload.teacherId]
    );
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Account not found' });
    }

    const t = rows[0];
    if (t.status !== 'active') {
      return res.status(403).json({ error: 'Your account is not active' });
    }

    req.teacher = {
      id: t.id,
      name: t.name,
      email: t.email,
      schoolId: t.school_id,
      role: t.role
    };
    next();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

function requireAdmin(req, res, next) {
  requireTeacher(req, res, () => {
    if (req.teacher.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access only' });
    }
    next();
  });
}

// ── PARENTS (the KidLearn app) ──
async function requireParent(req, res, next) {
  try {
    const token = readToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Please log in' });
    }

    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch (e) {
      return res.status(401).json({ error: 'Session expired. Please log in again.' });
    }

    // Teacher tokens have no parentId, so they can never pass here
    if (!payload.parentId) {
      return res.status(401).json({ error: 'Please log in as a parent' });
    }

    const [rows] = await db.query(
      'SELECT id, name, email FROM parents WHERE id = ?',
      [payload.parentId]
    );
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Account not found' });
    }

    req.parent = { id: rows[0].id, name: rows[0].name, email: rows[0].email };
    next();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

module.exports = { requireTeacher, requireAdmin, requireParent };