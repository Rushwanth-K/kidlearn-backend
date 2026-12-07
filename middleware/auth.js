// auth.js — checks the teacher's login token on protected routes.
// The teacher is looked up in the database on every request, so a disabled
// teacher or a changed role takes effect immediately.

const jwt = require('jsonwebtoken');
const db = require('../database');

async function requireTeacher(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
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

module.exports = { requireTeacher, requireAdmin };