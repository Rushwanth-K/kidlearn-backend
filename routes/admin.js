// admin.js — school admin tools: classes and teachers.
// Every route here needs a logged-in teacher whose role is 'admin',
// and an admin can only see and change their own school.

const express = require('express');
const router = express.Router();
const db = require('../database');
const { requireAdmin } = require('../middleware/auth');

router.use(requireAdmin);

const ID_PATTERN = /^[A-Za-z0-9_]+$/;

// Trim and collapse extra spaces
function tidyText(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

// Expected students is optional: empty -> null, otherwise a whole number 1-500
function parseExpected(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 500) return { ok: false };
  return { ok: true, value: n };
}

// ─────────────────────────────────────────
// CLASSES
// ─────────────────────────────────────────

// GET /api/admin/classes — this school's classes, with how many lessons each has
router.get('/classes', async (req, res) => {
  try {
    const [classes] = await db.query(
      `SELECT c.id, c.standard_id, c.class_name, c.expected_students,
              (SELECT COUNT(*) FROM school_videos v
                WHERE v.school_id = c.school_id AND v.standard_id = c.standard_id) AS lesson_count
       FROM classes c
       WHERE c.school_id = ?
       ORDER BY c.class_name`,
      [req.teacher.schoolId]
    );
    res.json(classes);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/admin/classes — create a class
router.post('/classes', async (req, res) => {
  try {
    const standardId = String(req.body.standard_id || '').trim().toUpperCase();
    const className = tidyText(req.body.class_name);
    const expected = parseExpected(req.body.expected_students);

    if (!standardId || !ID_PATTERN.test(standardId) || standardId.length > 50) {
      return res.status(400).json({
        error: 'Class ID can only contain letters, numbers and underscores (maximum 50 characters)'
      });
    }
    if (!className || className.length > 100) {
      return res.status(400).json({ error: 'Class name is required (maximum 100 characters)' });
    }
    if (!expected.ok) {
      return res.status(400).json({ error: 'Expected students must be a whole number from 1 to 500' });
    }

    const [result] = await db.query(
      'INSERT INTO classes (school_id, standard_id, class_name, expected_students) VALUES (?, ?, ?, ?)',
      [req.teacher.schoolId, standardId, className, expected.value]
    );

    res.json({ message: 'Class created', id: result.insertId });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'This Class ID already exists in your school' });
    }
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/admin/classes/:id — rename a class or change the expected student count.
// The Class ID itself cannot change, because lessons are linked to it.
router.put('/classes/:id', async (req, res) => {
  try {
    const classId = parseInt(req.params.id, 10);
    const className = tidyText(req.body.class_name);
    const expected = parseExpected(req.body.expected_students);

    if (!Number.isInteger(classId) || classId <= 0) {
      return res.status(400).json({ error: 'Invalid class' });
    }
    if (!className || className.length > 100) {
      return res.status(400).json({ error: 'Class name is required (maximum 100 characters)' });
    }
    if (!expected.ok) {
      return res.status(400).json({ error: 'Expected students must be a whole number from 1 to 500' });
    }

    const [rows] = await db.query(
      'SELECT id FROM classes WHERE id = ? AND school_id = ?',
      [classId, req.teacher.schoolId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Class not found' });
    }

    await db.query(
      'UPDATE classes SET class_name = ?, expected_students = ? WHERE id = ? AND school_id = ?',
      [className, expected.value, classId, req.teacher.schoolId]
    );

    res.json({ message: 'Class updated' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/admin/classes/:id — only a class that has no lessons
router.delete('/classes/:id', async (req, res) => {
  try {
    const classId = parseInt(req.params.id, 10);
    if (!Number.isInteger(classId) || classId <= 0) {
      return res.status(400).json({ error: 'Invalid class' });
    }

    const [rows] = await db.query(
      'SELECT id, standard_id FROM classes WHERE id = ? AND school_id = ?',
      [classId, req.teacher.schoolId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Class not found' });
    }

    const [used] = await db.query(
      'SELECT COUNT(*) AS n FROM school_videos WHERE school_id = ? AND standard_id = ?',
      [req.teacher.schoolId, rows[0].standard_id]
    );
    if (used[0].n > 0) {
      return res.status(409).json({
        error: 'This class still has lessons. Delete its lessons first.'
      });
    }

    await db.query('DELETE FROM classes WHERE id = ? AND school_id = ?', [classId, req.teacher.schoolId]);
    res.json({ message: 'Class deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─────────────────────────────────────────
// TEACHERS
// ─────────────────────────────────────────

// GET /api/admin/teachers — this school's teachers (pending ones first)
router.get('/teachers', async (req, res) => {
  try {
    const [teachers] = await db.query(
      `SELECT id, name, email, role, status
       FROM teachers
       WHERE school_id = ?
       ORDER BY FIELD(status, 'pending', 'active', 'disabled'), name`,
      [req.teacher.schoolId]
    );
    res.json(teachers);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/admin/teachers/:id/status — accept ('active') or disable ('disabled') a teacher
router.put('/teachers/:id/status', async (req, res) => {
  try {
    const teacherId = parseInt(req.params.id, 10);
    const status = req.body.status;

    if (!Number.isInteger(teacherId) || teacherId <= 0) {
      return res.status(400).json({ error: 'Invalid teacher' });
    }
    if (status !== 'active' && status !== 'disabled') {
      return res.status(400).json({ error: "status must be 'active' or 'disabled'" });
    }

    const [rows] = await db.query(
      'SELECT id, role FROM teachers WHERE id = ? AND school_id = ?',
      [teacherId, req.teacher.schoolId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Teacher not found in your school' });
    }
    if (rows[0].role === 'admin') {
      return res.status(400).json({ error: 'Admin accounts cannot be changed here' });
    }

    await db.query(
      'UPDATE teachers SET status = ? WHERE id = ? AND school_id = ?',
      [status, teacherId, req.teacher.schoolId]
    );

    res.json({ message: status === 'active' ? 'Teacher accepted' : 'Teacher disabled' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;