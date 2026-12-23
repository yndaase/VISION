// API endpoint for WAEC Past Questions with Vercel Blob Storage
// This handles fetching, uploading, and managing past question PDFs

import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import admin from 'firebase-admin';

// Initialize Cloudflare R2 (S3 Client)
const r2Client = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
  },
});
const BUCKET_NAME = process.env.R2_BUCKET_NAME || 'vision-edu-materials';

// Initialize Firebase Admin
if (!admin.apps.length) {
  try {
    let rawKey = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!rawKey) {
      console.error('[WAEC API] FIREBASE_SERVICE_ACCOUNT is not configured');
    } else {
      if (rawKey.startsWith("'") && rawKey.endsWith("'")) rawKey = rawKey.slice(1, -1);
      if (rawKey.startsWith('"') && rawKey.endsWith('"')) rawKey = rawKey.slice(1, -1);
      const serviceAccount = JSON.parse(rawKey);
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    }
  } catch (err) {
    console.error('Firebase admin init error:', err);
  }
}
const db = admin.apps.length ? admin.firestore() : null;

function isR2Configured() {
  return Boolean(
    process.env.R2_ACCOUNT_ID &&
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY
  );
}

function slugifyPart(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// Mock data for development - Replace with actual Vercel Blob queries in production
const mockQuestions = [
  {
    id: 'waec-math-2024-obj',
    subject: 'Mathematics',
    year: 2024,
    title: 'WAEC Mathematics 2024 - Objective',
    paperType: 'objective',
    duration: '2 hours',
    questions: 50,
    blobUrl: null,
    uploadedAt: '2024-01-15T10:00:00Z'
  },
  {
    id: 'waec-math-2024-theory',
    subject: 'Mathematics',
    year: 2024,
    title: 'WAEC Mathematics 2024 - Theory',
    paperType: 'theory',
    duration: '3 hours',
    questions: 13,
    blobUrl: null,
    uploadedAt: '2024-01-15T10:00:00Z'
  },
  {
    id: 'waec-english-2024-obj',
    subject: 'English',
    year: 2024,
    title: 'WAEC English Language 2024 - Objective',
    paperType: 'objective',
    duration: '2 hours',
    questions: 60,
    blobUrl: null,
    uploadedAt: '2024-01-15T10:00:00Z'
  },
  {
    id: 'waec-physics-2023-obj',
    subject: 'Physics',
    year: 2023,
    title: 'WAEC Physics 2023 - Objective',
    paperType: 'objective',
    duration: '2 hours',
    questions: 50,
    blobUrl: null,
    uploadedAt: '2023-05-20T10:00:00Z'
  },
  {
    id: 'waec-chemistry-2023-theory',
    subject: 'Chemistry',
    year: 2023,
    title: 'WAEC Chemistry 2023 - Theory',
    paperType: 'theory',
    duration: '3 hours',
    questions: 8,
    blobUrl: null,
    uploadedAt: '2023-05-20T10:00:00Z'
  },
  {
    id: 'waec-biology-2023-practical',
    subject: 'Biology',
    year: 2023,
    title: 'WAEC Biology 2023 - Practical',
    paperType: 'practical',
    duration: '2 hours 30 minutes',
    questions: 3,
    blobUrl: null,
    uploadedAt: '2023-05-20T10:00:00Z'
  },
  {
    id: 'waec-economics-2022-obj',
    subject: 'Economics',
    year: 2022,
    title: 'WAEC Economics 2022 - Objective',
    paperType: 'objective',
    duration: '2 hours',
    questions: 50,
    blobUrl: null,
    uploadedAt: '2022-06-10T10:00:00Z'
  },
  {
    id: 'waec-geography-2022-theory',
    subject: 'Geography',
    year: 2022,
    title: 'WAEC Geography 2022 - Theory',
    paperType: 'theory',
    duration: '3 hours',
    questions: 6,
    blobUrl: null,
    uploadedAt: '2022-06-10T10:00:00Z'
  },
  {
    id: 'waec-literature-2021-obj',
    subject: 'Literature',
    year: 2021,
    title: 'WAEC Literature in English 2021 - Objective',
    paperType: 'objective',
    duration: '2 hours',
    questions: 50,
    blobUrl: null,
    uploadedAt: '2021-07-15T10:00:00Z'
  }
];

export default async function handler(req, res) {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    // Light auth check — only block on writes; reads are open to any session holder
    const authHeader = req.headers.authorization || (req.query.token ? `Bearer ${req.query.token}` : null);
    const isWrite = req.method === 'POST' || req.method === 'DELETE';
    const isGetUploadUrl = req.method === 'GET' && req.query.action === 'get-upload-url';
    const isProxyUpload = req.method === 'PUT' && req.query.action === 'upload';
    
    const trimmedAuth = (authHeader || '').trim();
    const hasValidAuth = Boolean(
      trimmedAuth &&
      trimmedAuth !== 'Bearer' &&
      trimmedAuth !== 'Bearer null' &&
      trimmedAuth !== 'Bearer undefined'
    );
    if ((isWrite || isGetUploadUrl || isProxyUpload) && !hasValidAuth) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Admin authentication required.' });
    }

    if (isProxyUpload) {
      return await handleProxyUpload(req, res);
    }

    if (isGetUploadUrl) {
      return await handleGetUploadUrl(req, res);
    }

    if (req.method === 'GET' && req.query.action === 'download') {
      return await handleProxyDownload(req, res);
    }

    // Route handling
    if (req.method === 'GET' && !req.query.action) {
      // List questions request
      return await handleGetQuestions(req, res);
    } else if (req.method === 'POST') {
      return await handleUploadQuestion(req, res);
    } else if (req.method === 'DELETE') {
      return await handleDeleteQuestion(req, res);
    } else {
      return res.status(405).json({ error: 'Method not allowed' });
    }
  } catch (error) {
    console.error('[WAEC API] Unhandled error:', error);
    // Return mock data for GET requests as graceful fallback
    if (req.method === 'GET' && !req.query.action) {
      return res.status(200).json({
        success: true,
        questions: mockQuestions,
        total: mockQuestions.length,
        warning: 'Using fallback data due to error'
      });
    }
    return res.status(500).json({ 
      error: 'Internal server error',
      message: error.message 
    });
  }
}

// GET: Fetch all questions from Firestore
async function handleGetQuestions(req, res) {
  try {
    const { subject, year, paperType } = req.query;

    let questions = [];
    
    // Try Firestore first, but gracefully fall back to mock data
    if (db) {
      try {
        const snapshot = await db.collection('waec_questions').get();
        snapshot.forEach(doc => {
          questions.push(doc.data());
        });
        console.log(`[WAEC API] Loaded ${questions.length} questions from Firestore`);
      } catch (dbError) {
        console.error('[WAEC API] Firestore error, using mock data:', dbError.message);
        questions = [...mockQuestions];
      }
    } else {
      console.log('[WAEC API] No DB connection, using mock data');
      questions = [...mockQuestions]; // Fallback if DB not connected
    }

    // Apply filters
    if (subject && subject !== 'all') {
      questions = questions.filter(q => 
        (q.subject || '').toLowerCase() === subject.toLowerCase()
      );
    }

    if (year && year !== 'all') {
      questions = questions.filter(q => Number(q.year) === parseInt(year, 10));
    }

    if (paperType && paperType !== 'all') {
      questions = questions.filter(q => q.paperType === paperType);
    }

    questions.sort((a, b) => {
      const yearDiff = (Number(b.year) || 0) - (Number(a.year) || 0);
      if (yearDiff !== 0) return yearDiff;
      return new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0);
    });

    return res.status(200).json({
      success: true,
      questions: questions,
      total: questions.length
    });
  } catch (error) {
    console.error('[WAEC API] Error fetching questions:', error);
    // Return mock data as last resort
    return res.status(200).json({
      success: true,
      questions: mockQuestions,
      total: mockQuestions.length,
      warning: 'Using fallback data'
    });
  }
}

// PUT: Upload file directly through API proxy (bypasses browser CORS for R2)
async function handleProxyUpload(req, res) {
  try {
    if (!isR2Configured()) {
      console.error('[WAEC API] R2 environment variables not configured');
      return res.status(500).json({
        error: 'Storage not configured',
        message: 'Please set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY in environment variables.'
      });
    }

    const { fileKey, contentType } = req.query;
    if (!fileKey) {
      return res.status(400).json({ error: 'fileKey required' });
    }

    const MAX_SIZE = 4.5 * 1024 * 1024; // 4.5MB limit for Vercel serverless request body
    let fileBuffer;

    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > MAX_SIZE) {
        return res.status(413).json({
          error: 'File too large',
          message: 'File exceeds 4.5MB API proxy limit. Configure R2 CORS for direct upload.'
        });
      }
      fileBuffer = req.body;
    } else {
      const chunks = [];
      let totalSize = 0;

      try {
        for await (const chunk of req) {
          totalSize += chunk.length;
          if (totalSize > MAX_SIZE) {
            return res.status(413).json({
              error: 'File too large',
              message: 'File exceeds 4.5MB API proxy limit. Configure R2 CORS for direct upload.'
            });
          }
          chunks.push(chunk);
        }
      } catch (err) {
        console.error('[WAEC API] Error reading upload body:', err.message);
        return res.status(400).json({ error: 'Failed to read file data', message: err.message });
      }

      fileBuffer = Buffer.concat(chunks);
    }

    if (!fileBuffer || fileBuffer.length === 0) {
      return res.status(400).json({ error: 'Empty file payload', message: 'No PDF data received.' });
    }

    const command = new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: fileKey,
      Body: fileBuffer,
      ContentType: contentType || 'application/pdf',
    });

    await r2Client.send(command);
    console.log(`[WAEC API] Uploaded via proxy to R2: ${fileKey} (${fileBuffer.length} bytes)`);
    return res.status(200).json({ success: true, fileKey });
  } catch (error) {
    console.error('[WAEC API] Proxy upload error:', error);
    return res.status(500).json({
      error: 'Failed to upload file to R2',
      message: error.message
    });
  }
}

// GET: Generate pre-signed URL for client upload to Cloudflare R2
async function handleGetUploadUrl(req, res) {
  try {
    if (!isR2Configured()) {
      console.error('[WAEC API] R2 environment variables not configured');
      return res.status(500).json({
        error: 'Storage not configured',
        message: 'Please set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY in environment variables.'
      });
    }

    const { fileKey, contentType } = req.query;
    if (!fileKey) return res.status(400).json({ error: 'fileKey required' });

    const command = new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: fileKey,
      ContentType: contentType || 'application/pdf',
    });

    // URL expires in 1 hour
    const uploadUrl = await getSignedUrl(r2Client, command, { expiresIn: 3600 });
    
    return res.status(200).json({ uploadUrl, fileKey });
  } catch (error) {
    console.error('R2 pre-signed URL generation error:', error);
    return res.status(500).json({ error: 'Failed to generate upload URL', message: error.message });
  }
}

// POST: Upload a new question PDF metadata to database
async function handleUploadQuestion(req, res) {
  try {
    const { 
      subject, 
      year, 
      paperType, 
      title, 
      duration, 
      questions: questionCount,
      fileData,
      blobUrl,
      fileName 
    } = req.body || {};

    // Validate required fields
    if (!subject || !year || !paperType || !fileName) {
      return res.status(400).json({ 
        error: 'Missing required fields',
        required: ['subject', 'year', 'paperType', 'fileName']
      });
    }

    // Generate unique, URL-safe ID
    const id = `waec-${slugifyPart(subject)}-${parseInt(year, 10)}-${slugifyPart(paperType)}`;
    const safeFileName = String(fileName).replace(/[^a-zA-Z0-9._-]/g, '_');

    let finalBlobUrl = blobUrl || `waec-questions/${id}/${safeFileName}`;

    // Fallback for base64 (if someone uses old method)
    if (fileData) {
      if (!isR2Configured()) {
        return res.status(500).json({
          error: 'Storage not configured',
          message: 'Please set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY in environment variables.'
        });
      }
      const buffer = Buffer.from(fileData, 'base64');
      const command = new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: finalBlobUrl,
        Body: buffer,
        ContentType: 'application/pdf'
      });
      await r2Client.send(command);
    }

    // Save metadata to database
    if (!db) {
      return res.status(500).json({
        error: 'Database not configured',
        message: 'Firebase Admin is not initialized. Check FIREBASE_SERVICE_ACCOUNT in environment variables.'
      });
    }

    // Create question metadata
    const parsedQuestions = questionCount ? parseInt(questionCount, 10) : null;
    const questionMetadata = {
      id,
      subject,
      year: parseInt(year, 10),
      title: title || `WAEC ${subject} ${year} - ${paperType}`,
      paperType,
      duration: duration || '3 hours',
      questions: Number.isNaN(parsedQuestions) ? null : parsedQuestions,
      blobUrl: finalBlobUrl,
      uploadedAt: new Date().toISOString()
    };

    await db.collection('waec_questions').doc(id).set(questionMetadata);

    return res.status(201).json({
      success: true,
      message: 'Question uploaded successfully',
      question: questionMetadata,
      blobUrl: finalBlobUrl
    });
  } catch (error) {
    console.error('Error uploading question:', error);
    return res.status(500).json({ 
      error: 'Failed to upload question',
      message: error.message
    });
  }
}

// DELETE: Remove a question from Vercel Blob
async function handleDeleteQuestion(req, res) {
  try {
    const { id } = req.query;

    if (!id) {
      return res.status(400).json({ error: 'Question ID required' });
    }

    if (!db) {
      return res.status(500).json({
        error: 'Database not configured',
        message: 'Firebase Admin is not initialized.'
      });
    }

    let blobUrlToDelete = null;

    const doc = await db.collection('waec_questions').doc(id).get();
    if (doc.exists) {
      blobUrlToDelete = doc.data().blobUrl;
      await db.collection('waec_questions').doc(id).delete();
    }

    // Delete from R2
    if (blobUrlToDelete && isR2Configured()) {
      try {
        const command = new DeleteObjectCommand({
          Bucket: BUCKET_NAME,
          Key: blobUrlToDelete
        });
        await r2Client.send(command);
      } catch (r2Err) {
        console.error('Error deleting from R2:', r2Err);
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Question deleted successfully'
    });
  } catch (error) {
    console.error('Error deleting question:', error);
    return res.status(500).json({ 
      error: 'Failed to delete question',
      message: error.message 
    });
  }
}

// GET: Proxy download for private R2 blobs (generates pre-signed URL and redirects)
async function handleProxyDownload(req, res) {
  try {
    const { questionId, download } = req.query;

    if (!questionId) {
      return res.status(400).send('Question ID required');
    }

    let question = null;
    if (db) {
      const doc = await db.collection('waec_questions').doc(questionId).get();
      if (doc.exists) question = doc.data();
    } else {
      question = mockQuestions.find(q => q.id === questionId);
    }

    if (!question || !question.blobUrl) {
      return res.status(404).send('File not found or not yet uploaded');
    }

    if (!isR2Configured()) {
      return res.status(500).send('Storage not configured');
    }

    // Generate pre-signed URL for Cloudflare R2
    const commandParams = {
      Bucket: BUCKET_NAME,
      Key: question.blobUrl,
    };

    if (download === '1') {
      const filename = `${question.subject}_${question.year}_${question.paperType}.pdf`;
      commandParams.ResponseContentDisposition = `attachment; filename="${filename}"`;
    } else {
      commandParams.ResponseContentDisposition = `inline`;
      commandParams.ResponseContentType = 'application/pdf';
    }

    const command = new GetObjectCommand(commandParams);
    const presignedUrl = await getSignedUrl(r2Client, command, { expiresIn: 3600 });

    // Redirect user to the pre-signed R2 URL (offloads bandwidth to Cloudflare)
    return res.redirect(302, presignedUrl);
  } catch (error) {
    console.error('Proxy download error:', error);
    return res.status(500).send('Failed to serve download');
  }
}

// End of file
