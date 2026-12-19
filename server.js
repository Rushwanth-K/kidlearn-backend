// server.js — this is the starting point of your backend
// Just like main.dart is the starting point of Flutter

const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

// Load environment variables from .env file
dotenv.config();

const app = express();

// Middleware — these run on every request
app.use(cors());              // allows Flutter to call this server
app.use(express.json());      // allows reading JSON data from requests

// Routes — these handle different URL paths
const authRoutes = require('./routes/auth');
const videoRoutes = require('./routes/videos');
const childrenRoutes = require('./routes/children');
const schoolRoutes = require('./routes/schools');
const teacherRoutes = require('./routes/teachers');
const creatorRoutes = require('./routes/creators');
const schoolHistoryRoutes = require('./routes/schoolHistory');
const adminRoutes = require('./routes/admin');
const consentRoutes = require('./routes/consent');
const ownerRoutes = require('./routes/owner');

app.use('/api/auth', authRoutes);
app.use('/api/videos', videoRoutes);
app.use('/api/children', childrenRoutes);
app.use('/api/schools', schoolRoutes);
app.use('/api/consent', consentRoutes);
app.use('/api/teachers', teacherRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/creators', creatorRoutes);
app.use('/api/owner', ownerRoutes);
app.use('/api/videos', schoolHistoryRoutes);

// Test route — to check if server is running
app.get('/', (req, res) => {
  res.json({ message: 'KidLearn backend is running!' });
});

// Start the server on port 3000
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
process.on('uncaughtException', (err) => {
  console.error('Error:', err.message);
});