// auth.js — checks login tokens on protected routes.
// The person is looked up in the database on every request, so a disabled
// account or a changed role takes effect immediately.

const jwt = require('jsonwebtoken');
const db = require('../database');

function readToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

// Verifies the token. Returns the payload, or sends a 401 and returns null.
function verifyToken(req, res) {
  const token = readToken(req);
  if (!token) {
    res.status(401).json({ error: 'Please log in' });
    return null;
  }
  try {
    return jwt.verify(token, process.env.JWT_SECRET);
  } catch (e) {
    res.status(401).json({ error: 'Session expired. Please log in again.' });
    return null;
  }
}

// ── TEACHERS AND SCHOOL ADMINS ──
async function requireTeacher(req, res, next) {
  try {
    const payload = verifyToken(req, res);
    if (!payload) return;

    // Parent and creator tokens have no teacherId, so they can never pass here
    if (!payload.teacherId) {
      return res.status(401).json({ error: 'Please log in as a teacher' });
    }

    const [rows] = await db.query(
      `SELECT t.id, t.name, t.email, t.school_id, t.role, t.status, s.status AS school_status
       FROM teachers t
       LEFT JOIN schools s ON s.school_id = t.school_id
       WHERE t.id = ?`,
      [payload.teacherId]
    );
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Account not found' });
    }

    const t = rows[0];
    if (t.status !== 'active') {
      return res.status(403).json({ error: 'Your account is not active' });
    }
    // Only an approved school can use the teacher and admin features, even with a valid token
    if (t.school_status === 'pending') {
      return res.status(403).json({ error: 'Your school is waiting for approval' });
    }
    if (t.school_status !== 'approved') {
      return res.status(403).json({ error: 'Your school registration was not approved' });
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
    const payload = verifyToken(req, res);
    if (!payload) return;

    // Teacher and creator tokens have no parentId, so they can never pass here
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

// ── CONTENT CREATORS (the creator portal) ──
async function requireCreator(req, res, next) {
  try {
    const payload = verifyToken(req, res);
    if (!payload) return;

    // Parent and teacher tokens have no creatorId, so they can never pass here
    if (!payload.creatorId) {
      return res.status(401).json({ error: 'Please log in as a creator' });
    }

    const [rows] = await db.query(
      'SELECT id, creator_name, name, email, status FROM content_creators WHERE id = ?',
      [payload.creatorId]
    );
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Account not found' });
    }

    const c = rows[0];
    if (c.status !== 'active') {
      return res.status(403).json({ error: 'Your account is not active' });
    }

    req.creator = { id: c.id, creatorName: c.creator_name, name: c.name, email: c.email };
    next();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

// ── OWNER (the platform owner; the login lives in environment variables, not the database) ──
function requireOwner(req, res, next) {
  const payload = verifyToken(req, res);
  if (!payload) return;

  const ownerEmail = (process.env.OWNER_EMAIL || '').trim().toLowerCase();
  // Parent, teacher and creator tokens never have owner: true, so they can never pass here
  if (!ownerEmail || payload.owner !== true || String(payload.email || '').toLowerCase() !== ownerEmail) {
    return res.status(401).json({ error: 'Please log in as the owner' });
  }

  req.owner = { email: ownerEmail };
  next();
}

module.exports = { requireTeacher, requireAdmin, requireParent, requireCreator, requireOwner };