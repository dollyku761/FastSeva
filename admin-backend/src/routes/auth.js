const express = require('express');
const Admin = require('../models/Admin');
const User = require('../models/User');
const { generateToken, authMiddleware } = require('../middleware/auth');

const router = express.Router();

// Unified Login (User + Admin)
router.post('/login', async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).json({ error: 'Email and password required' });
    }

    try {
        // First check in User collection
        let user = await User.findOne({ email, isActive: true });
        let role = 'user';

        // If not found in User, check in Admin collection
        if (!user) {
            // Accept either admin email or admin username in the "email" field for compatibility
            user = await Admin.findOne({
                status: 'approved',
                $or: [{ email }, { username: email }]
            });
            if (user) role = 'admin';
        }

        if (!user) {
            return res.status(401).json({ error: 'Invalid credentials or account not active' });
        }

        const isMatch = await user.comparePassword(password);

        if (!isMatch) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const token = generateToken(user._id);
        res.json({
            token,
            message: 'Login successful',
            user: {
                _id: user._id,
                name: user.firstName ? `${user.firstName} ${user.lastName}` : user.username,
                email: user.email,
                role: role,
                userType: user.userType || null
            }
        });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// User Signup
router.post('/signup', async (req, res) => {
    const { firstName, lastName, email, password, confirmPassword, role, userType } = req.body;

    if (!firstName || !lastName || !email || !password) {
        return res.status(400).json({ error: 'All fields required' });
    }

    if (password !== confirmPassword) {
        return res.status(400).json({ error: 'Passwords do not match' });
    }

    if (password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    try {
        // Check if email already exists in User or Admin
        const existingUser = await User.findOne({ email });
        const existingAdmin = await Admin.findOne({ email });

        if (existingUser || existingAdmin) {
            return res.status(400).json({ error: 'Email already registered' });
        }

        // Create user based on role
        if (role === 'admin') {
            // Create pending admin request with unique username
            const baseUsername = email.split('@')[0];
            const uniqueUsername = `${baseUsername}_${Date.now()}`;

            const admin = new Admin({
                username: uniqueUsername,
                email,
                password,
                status: 'pending'
            });
            await admin.save();
            res.status(201).json({ message: 'Admin signup request submitted. Awaiting approval.', role: 'admin', needsApproval: true });
        } else {
            // Create regular user
            const user = new User({
                firstName,
                lastName,
                email,
                password,
                role: 'user',
                userType: userType || 'customer'
            });
            await user.save();

            // Auto-login
            const token = generateToken(user._id);
            res.status(201).json({
                message: 'Account created successfully',
                token,
                user: {
                    _id: user._id,
                    name: `${firstName} ${lastName}`,
                    email: user.email,
                    role: 'user',
                    userType: user.userType
                }
            });
        }
    } catch (err) {
        console.error('Signup error details:', {
            message: err.message,
            code: err.code,
            name: err.name,
            errors: err.errors
        });

        let errorMsg = 'Failed to create account';

        if (err.code === 11000) {
            const field = Object.keys(err.keyPattern)[0];
            errorMsg = `${field.charAt(0).toUpperCase() + field.slice(1)} already registered`;
        } else if (err.errors) {
            // Handle Mongoose validation errors
            const firstError = Object.values(err.errors)[0];
            errorMsg = firstError?.message || 'Validation error';
        } else if (err.message) {
            errorMsg = err.message;
        }

        res.status(500).json({ error: errorMsg });
    }
});

// Admin Signup Request
router.post('/admin-signup', async (req, res) => {
    const { username, email, password, confirmPassword } = req.body;

    if (!username || !email || !password) {
        return res.status(400).json({ error: 'All fields required' });
    }

    if (password !== confirmPassword) {
        return res.status(400).json({ error: 'Passwords do not match' });
    }

    if (password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    try {
        // Check if admin already exists (in Admin collection)
        const existingAdmin = await Admin.findOne({ $or: [{ username }, { email }] });
        if (existingAdmin) {
            return res.status(400).json({ error: 'Username or email already exists' });
        }

        // Check if email exists in User collection
        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({ error: 'Email already registered as a user' });
        }

        // Create pending admin request
        const admin = new Admin({
            username,
            email,
            password,
            status: 'pending'
        });

        await admin.save();
        res.status(201).json({ message: 'Signup request submitted. Awaiting admin approval.' });
    } catch (err) {
        // Handle MongoDB duplicate key error
        if (err.code === 11000) {
            const field = Object.keys(err.keyPattern)[0];
            return res.status(400).json({ error: `${field} already exists` });
        }
        console.error('Signup error details:', err);
        res.status(500).json({ error: err.message || 'Failed to create signup request' });
    }
});

// Get pending admin requests (admin only)
router.get('/requests', authMiddleware, async (req, res) => {
    try {
        const requests = await Admin.find({ status: 'pending' }).select('-password');
        res.json(requests);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch requests' });
    }
});

// Approve admin (admin only)
router.post('/approve/:id', authMiddleware, async (req, res) => {
    try {
        const admin = await Admin.findByIdAndUpdate(
            req.params.id,
            { status: 'approved', approvedBy: req.admin.adminId, approvedAt: new Date() },
            { new: true }
        );
        if (!admin) return res.status(404).json({ error: 'Not found' });
        res.json({ message: 'Admin approved', admin });
    } catch (err) {
        res.status(500).json({ error: 'Failed to approve admin' });
    }
});

// Reject admin (admin only)
router.post('/reject/:id', authMiddleware, async (req, res) => {
    try {
        const admin = await Admin.findByIdAndUpdate(
            req.params.id,
            { status: 'rejected' },
            { new: true }
        );
        if (!admin) return res.status(404).json({ error: 'Not found' });
        res.json({ message: 'Admin rejected', admin });
    } catch (err) {
        res.status(500).json({ error: 'Failed to reject admin' });
    }
});

// Get all approved admins (admin only)
router.get('/admins', authMiddleware, async (req, res) => {
    try {
        const admins = await Admin.find({ status: 'approved' }).select('-password');
        res.json(admins);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch admins' });
    }
});

// Get all users (admin only)
router.get('/users', authMiddleware, async (req, res) => {
    try {
        const users = await User.find({ isActive: true }).select('-password').sort({ createdAt: -1 });
        res.json(users);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch users' });
    }
});

// Get pending admin requests (admin only)
router.get('/requests', authMiddleware, async (req, res) => {
    try {
        const requests = await Admin.find({ status: 'pending' }).select('-password');
        res.json(requests);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch requests' });
    }
});

// Approve admin (admin only)
router.post('/approve/:id', authMiddleware, async (req, res) => {
    try {
        const admin = await Admin.findByIdAndUpdate(
            req.params.id,
            { status: 'approved', approvedBy: req.admin?.adminId, approvedAt: new Date() },
            { new: true }
        );
        if (!admin) return res.status(404).json({ error: 'Not found' });
        res.json({ message: 'Admin approved', admin });
    } catch (err) {
        res.status(500).json({ error: 'Failed to approve admin' });
    }
});

// Reject admin (admin only)
router.post('/reject/:id', authMiddleware, async (req, res) => {
    try {
        const admin = await Admin.findByIdAndUpdate(
            req.params.id,
            { status: 'rejected' },
            { new: true }
        );
        if (!admin) return res.status(404).json({ error: 'Not found' });
        res.json({ message: 'Admin rejected', admin });
    } catch (err) {
        res.status(500).json({ error: 'Failed to reject admin' });
    }
});

// Forgot Password - Generate Reset Token
router.post('/forgot-password', async (req, res) => {
    const { email } = req.body;

    if (!email) {
        return res.status(400).json({ error: 'Email is required' });
    }

    try {
        // Check in User collection first
        let user = await User.findOne({ email });
        let isAdmin = false;

        // If not found in User, check Admin collection
        if (!user) {
            user = await Admin.findOne({ email });
            isAdmin = true;
        }

        if (!user) {
            return res.status(404).json({ error: 'No account found with this email' });
        }

        // Generate reset token (in production, use crypto.randomBytes)
        const resetToken = generateToken(user._id);

        // In production, you would:
        // 1. Save hashed token to database with expiry
        // 2. Send email with reset link
        // For demo, we'll just return the token

        res.json({
            message: 'Password reset token generated',
            resetToken: resetToken,
            email: user.email
        });
    } catch (err) {
        console.error('Forgot password error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Reset Password with Token
router.post('/reset-password', async (req, res) => {
    const { token, password } = req.body;

    if (!token || !password) {
        return res.status(400).json({ error: 'Token and password are required' });
    }

    if (password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    try {
        // Verify token and extract user ID
        const jwt = require('jsonwebtoken');
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const userId = decoded.adminId;

        // Find user in User collection
        let user = await User.findById(userId);
        let isAdmin = false;

        // If not found in User, check Admin collection
        if (!user) {
            user = await Admin.findById(userId);
            isAdmin = true;
        }

        if (!user) {
            return res.status(404).json({ error: 'Invalid or expired reset token' });
        }

        // Update password (will be hashed by pre-save hook)
        user.password = password;
        user.markModified('password');
        await user.save();

        res.json({
            message: 'Password reset successful',
            email: user.email
        });
    } catch (err) {
        console.error('Reset password error:', err);
        if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
            return res.status(400).json({ error: 'Invalid or expired reset token' });
        }
        res.status(500).json({ error: 'Server error' });
    }
});

module.exports = router;
