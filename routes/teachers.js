// teachers.js — teacher register, login, and the classes a teacher can post to.
// A teacher must belong to an already-registered school (see schools.js).
// New teachers start as 'pending' until their school admin accepts them.

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../database');
const { requireTeacher } = require('../middleware/auth');

// POST /api/teachers/register — teacher creates an account under an existing school
router.post('/register', async (req, res) => {
  try {
    const { name, email, password, school_id } = req.body;

    if (!name || !email || !password || !school_id) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    const cleanEmail = String(email).trim();

    // Confirm the school actually exists (must be registered first via /api/schools/register)
    const [school] = await db.query(
      'SELECT school_id, status FROM schools WHERE LOWER(school_id) = LOWER(?)', [school_id]
    );
    if (school.length === 0) {
      return res.status(400).json({ error: 'School not found. Please register your school first.' });
    }
    // Use the school ID exactly as stored, so capitals always match
    const schoolId = school[0].school_id;
    // Teachers can only sign up under a school the owner has approved
    if (school[0].status !== 'approved') {
      return res.status(400).json({ error: 'This school is waiting for approval. Please register as a teacher after it is approved.' });
    }

    // Check if email already exists
    const [existing] = await db.query(
      'SELECT id FROM teachers WHERE email = ?', [cleanEmail]
    );
    if (existing.length > 0) {
      return res.status(400).json({ error: 'Email already registered' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    // New teachers wait for the school admin to accept them
    const [result] = await db.query(
      `INSERT INTO teachers (name, email, password, school_id, role, status)
       VALUES (?, ?, ?, ?, 'teacher', 'pending')`,
      [name, cleanEmail, hashedPassword, schoolId]
    );

    res.json({
      message: 'Account created. Your school admin must approve it before you can log in.',
      teacherId: result.insertId,
      name: name,
      schoolId: schoolId,
      status: 'pending'
    });

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/teachers/login — teacher logs in
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    const [rows] = await db.query(
      'SELECT * FROM teachers WHERE email = ?', [String(email || '').trim()]
    );
    if (rows.length === 0) {
      return res.status(400).json({ error: 'Email not found' });
    }

    const teacher = rows[0];

    const isMatch = await bcrypt.compare(password || '', teacher.password);
    if (!isMatch) {
      return res.status(400).json({ error: 'Wrong password' });
    }

    if (teacher.status === 'pending') {
      return res.status(403).json({ error: 'Your account is waiting for approval from your school admin.' });
    }
    if (teacher.status === 'disabled') {
      return res.status(403).json({ error: 'This account has been disabled. Please contact your school admin.' });
    }

    // Only an approved school can log in (admins and teachers alike)
    const [schoolRows] = await db.query(
      'SELECT status FROM schools WHERE school_id = ?', [teacher.school_id]
    );
    const schoolStatus = schoolRows.length > 0 ? schoolRows[0].status : null;
    if (schoolStatus === 'pending') {
      return res.status(403).json({ error: 'Your school is waiting for approval. You can log in once KidLearn approves it.' });
    }
    if (schoolStatus !== 'approved') {
      return res.status(403).json({ error: 'Your school registration was not approved. Please contact KidLearn support.' });
    }

    // JWT includes teacherId, schoolId and role. The server also re-checks the
    // database on protected routes, so the token alone never grants access.
    const token = jwt.sign(
      { teacherId: teacher.id, schoolId: teacher.school_id, email: teacher.email, role: teacher.role },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      message: 'Login successful',
      token: token,
      teacher: {
        id: teacher.id,
        name: teacher.name,
        email: teacher.email,
        schoolId: teacher.school_id,
        role: teacher.role
      }
    });

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/teachers/classes — the classes of the logged-in teacher's school
// (used by the upload form dropdown; any active teacher or admin of the school can read it)
router.get('/classes', requireTeacher, async (req, res) => {
  try {
    const [classes] = await db.query(
      `SELECT id, standard_id, class_name, expected_students
       FROM classes
       WHERE school_id = ?
       ORDER BY class_name`,
      [req.teacher.schoolId]
    );
    res.json(classes);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;