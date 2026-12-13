// creators.js — handles content creator register and login.
// Each creator picks a unique public creator_name, separate from their private name and email.
// New creators start as 'pending' and cannot log in until the owner activates them,
// because their videos go straight into the main library that every child sees.

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../database');

// To open registration to everyone, change 'pending' to 'active' on the next line.
const NEW_CREATOR_STATUS = 'pending';

// POST /api/creators/register — creator creates account
router.post('/register', async (req, res) => {
  try {
    const { creator_name, name, email, password } = req.body;

    if (!creator_name || !name || !email || !password) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    const cleanEmail = String(email).trim();

    // Check creator_name uniqueness (case-insensitive) — this is the public identity check
    const [existingName] = await db.query(
      'SELECT id FROM content_creators WHERE LOWER(creator_name) = LOWER(?)', [creator_name]
    );
    if (existingName.length > 0) {
      return res.status(400).json({ error: 'This creator name is already taken. Please choose another.' });
    }

    // Check email uniqueness separately — this is the login/account identity check
    const [existingEmail] = await db.query(
      'SELECT id FROM content_creators WHERE email = ?', [cleanEmail]
    );
    if (existingEmail.length > 0) {
      return res.status(400).json({ error: 'Email already registered' });
    }

    // Hash the password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Insert the creator
    const [result] = await db.query(
      'INSERT INTO content_creators (creator_name, name, email, password, status) VALUES (?, ?, ?, ?, ?)',
      [creator_name, name, cleanEmail, hashedPassword, NEW_CREATOR_STATUS]
    );

    res.json({
      message: NEW_CREATOR_STATUS === 'pending'
        ? 'Account created. It must be approved before you can log in and upload.'
        : 'Creator account created successfully',
      creatorId: result.insertId,
      creatorName: creator_name,
      status: NEW_CREATOR_STATUS
    });

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/creators/login — creator logs in
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    const [rows] = await db.query(
      'SELECT * FROM content_creators WHERE email = ?', [String(email || '').trim()]
    );
    if (rows.length === 0) {
      return res.status(400).json({ error: 'Email not found' });
    }

    const creator = rows[0];

    const isMatch = await bcrypt.compare(password || '', creator.password);
    if (!isMatch) {
      return res.status(400).json({ error: 'Wrong password' });
    }

    if (creator.status === 'pending') {
      return res.status(403).json({ error: 'Your account is waiting for approval.' });
    }
    if (creator.status === 'disabled') {
      return res.status(403).json({ error: 'This account has been disabled.' });
    }

    // JWT includes creatorId and creatorName. The server also re-checks the
    // database on protected routes, so the token alone never grants access.
    const token = jwt.sign(
      { creatorId: creator.id, creatorName: creator.creator_name, email: creator.email },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      message: 'Login successful',
      token: token,
      creator: { id: creator.id, creatorName: creator.creator_name, name: creator.name, email: creator.email }
    });

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;