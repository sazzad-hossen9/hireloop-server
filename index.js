import express from "express";
import cors from "cors";
import { MongoClient, ObjectId } from "mongodb";
import "dotenv/config";
import Stripe from "stripe";
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const app = express();
const PORT = process.env.PORT || 5000;
app.use(express.json());
app.use(cors());

// const logger = (req, res, next) => {
//   console.log("now heating api ", req.url, req.query);
//   next();
// };
const client = new MongoClient(
  `mongodb://${process.env.DB_USER}:${process.env.DB_PASSWORD}@ac-aj5i7wv-shard-00-00.eivcuwr.mongodb.net:27017,ac-aj5i7wv-shard-00-01.eivcuwr.mongodb.net:27017,ac-aj5i7wv-shard-00-02.eivcuwr.mongodb.net:27017/?ssl=true&replicaSet=atlas-679n6z-shard-0&authSource=admin`,
);
export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const connectClient = await connectToMongoDB();
const db = connectClient.db("hireloopdb");
const users = db.collection("user");
const jobs = db.collection("jobs");
const sessions = db.collection("session");
const applications = db.collection("applications");
const payments = db.collection("payments");

//! meddle
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).send({ massage: "Unauthorize" });
    return;
  }
  const token = authHeader.split(" ")[1];
  if (!token) {
    res.status(401).send({ massage: "Unauthorize" });
    return;
  }
  const result = await sessions.findOne({ token });
  if (!result) {
    res.status(401).send({ massage: "Unauthorize" });
    return;
  }

  if (!ObjectId.isValid(result.userId)) {
    res.status(401).send({ massage: "Unauthorize" });
    return;
  }

  const user = await users.findOne({ _id: new ObjectId(result.userId) });
  if (!user) {
    res.status(401).send({ massage: "Unauthorize" });
    return;
  }

  req.user = user;

  next();
};
// verify seeker
const verifySeeker = (req, res, next) => {
  if (req.user.role !== "seeker") {
    res.status(403).send({ massage: "Forbidden" });
    return;
  }
  next();
};
// verify recruiter

const verifyRecruiter = (req, res, next) => {
  if (req.user.role !== "recruiter") {
    res.status(403).send({ massage: "Forbidden" });
    return;
  }
  next();
};
// verify admin
const verifyAdmin = (req, res, next) => {
  if (req.user.role !== "admin") {
    res.status(403).send({ massage: "Forbidden" });
  }
  next();
};

/** One value arrives as a string, repeated values (?jobType=a&jobType=b) as an array. */
const toArray = (value) => (Array.isArray(value) ? value : [value]);

const APPLICATION_STATUSES = new Set([
  "applied",
  "review",
  "shortlisted",
  "interview",
  "rejected",
  "offered",
]);
const WORK_SETUPS = new Set(["remote", "hybrid", "onsite"]);
const JOB_TYPES = new Set(["full-time", "part-time", "contract", "internship"]);

app.get("/", (req, res) => {
  res.send("HELLO WORLD");
});

app.get("/users", async (req, res) => {
  const cursor = users.find({});
  const result = await cursor.toArray();
  res.send(result);
});
// app.get("/users/:id/role", async (req, res) => {
//   const { id } = req.params;
//   const query = { _id: new ObjectId(id) };
//   const updateDoc = {
//     $set: { role: req.body.role },
//   };
//   const result = await users.updateOne(query, updateDoc);
//   res.send(result);
// });
//! jobs section
app.post("/jobs", verifyToken, verifyRecruiter, async (req, res) => {
  const job = req.body;
  const result = await jobs.insertOne(job);
  res.status(201).send(result);
});

app.get("/jobs", async (req, res) => {
  const query = {};
  // console.log("query", req.query);

  if (req.query) {
    if (req.query.jobType) {
      query.jobType = { $in: toArray(req.query.jobType) };
    }
    if (req.query.recruiterId) {
      query.recruiterId = req.query.recruiterId;
    }
    if (req.query.isRemote) {
      // Jobs created from the form store "yes"; older/demo rows use booleans.
      query.isRemote =
        req.query.isRemote === "true"
          ? { $in: [true, "true", "yes"] }
          : { $in: [false, "false", "no"] };
    }
    if (req.query.jobCategory) {
      query.jobCategory = { $in: toArray(req.query.jobCategory) };
    }
    if (req.query.search) {
      query.$or = [
        { jobTitle: { $regex: req.query.search, $options: "i" } },
        { responsibilities: { $regex: req.query.search, $options: "i" } },
        { requirements: { $regex: req.query.search, $options: "i" } },
      ];
    }
  }
  const cursor = jobs.find(query);
  const result = await cursor.toArray();

  // The "Applicants" column is derived from the applications collection so it
  // always matches the applicant list, including jobs created without a count.
  const jobIds = result.map((job) => String(job._id));
  const counts = await applications
    .aggregate([
      { $match: { jobId: { $in: jobIds } } },
      { $group: { _id: "$jobId", count: { $sum: 1 } } },
    ])
    .toArray();
  const countByJob = new Map(counts.map((row) => [row._id, row.count]));

  res.send(
    result.map((job) => ({
      ...job,
      applicants: countByJob.get(String(job._id)) ?? 0,
    })),
  );
});
app.get("/jobs/:id", async (req, res) => {
  const { id } = req.params;
  const query = { _id: new ObjectId(id) };
  const result = await jobs.findOne(query);
  res.send(result);
});

app.delete("/jobs/:id", async (req, res) => {
  const { id } = req.params;
  const query = { _id: new ObjectId(id) };
  const result = await jobs.deleteOne(query);
  res.status(200).send(result);
});

//! applications section
app.post("/applications", verifyToken, verifySeeker, async (req, res) => {
  const query = {};
  const body = req.body ?? {};
  const required = ["jobId", "applicantId", "jobTitle", "companyName"];
  const missing = required.filter((field) => !body[field]);

  // if (missing.length > 0) {
  //   return res
  //     .status(400)
  //     .send({ message: `Missing required fields: ${missing.join(", ")}` });
  // }

  if (body.status && !APPLICATION_STATUSES.has(body.status)) {
    return res.status(400).send({ message: "Invalid application status." });
  }

  if (body.workSetup && !WORK_SETUPS.has(body.workSetup)) {
    return res.status(400).send({ message: "Invalid work setup." });
  }

  if (body.jobType && !JOB_TYPES.has(body.jobType)) {
    return res.status(400).send({ message: "Invalid job type." });
  }

  // One seeker can apply to a job once. `user_id` is the field name used by
  // the first version of the apply flow, so check both spellings.
  const duplicate = await applications.findOne({
    jobId: body.jobId,
    $or: [{ applicantId: body.applicantId }, { user_id: body.applicantId }],
  });

  // if (duplicate) {
  //   return res
  //     .status(409)
  //     .send({ message: "You have already applied to this job." });
  // }

  const now = new Date().toISOString();
  const { _id: _ignored, ...payload } = body;
  const document = {
    ...payload,
    status: payload.status ?? "applied",
    appliedAt: payload.appliedAt ?? now,
    archived: payload.archived ?? false,
    updatedAt: now,
  };

  const result = await applications.insertOne(document);
  res.status(201).send(result);
});

// The demo API has no auth middleware; the recruiter page is role-guarded.
// Add an ownership check here once the API is protected.
app.patch("/applications/:id/status", async (req, res) => {
  const { id } = req.params;
  const { status } = req.body ?? {};

  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid application id." });
  }

  if (!APPLICATION_STATUSES.has(status)) {
    return res.status(400).send({ message: "Invalid application status." });
  }

  const result = await applications.updateOne(
    { _id: new ObjectId(id) },
    { $set: { status, updatedAt: new Date().toISOString() } },
  );

  if (result.matchedCount === 0) {
    return res.status(404).send({ message: "Application not found." });
  }

  res.send({ updated: true, status });
});

app.get("/applications", verifyToken, async (req, res) => {
  const query = {};
  const { applicantId, jobId, status, archived, search } = req.query;

  if (jobId) {
    const jobQuery = { _id: new ObjectId(jobId) };
    const job = await jobs.findOne(jobQuery);
    if (
      job.recruiterId !== req.user._id.toString() &&
      req.user.role !== "admin"
    ) {
      res.status(403).send({ massage: "Forbidden" });
    }
    query.jobId = jobId;
  }

  if (applicantId) {
    // `user_id` keeps applications created before the rename readable.
    query.$or = [{ applicantId }, { user_id: applicantId }];
  }

  if (status) {
    query.status = { $in: toArray(status) };
  }

  if (archived === "true" || archived === "false") {
    query.archived = archived === "true";
  }

  if (search) {
    query.$and = [
      ...(query.$and ?? []),
      {
        $or: [
          { jobTitle: { $regex: search, $options: "i" } },
          { companyName: { $regex: search, $options: "i" } },
          { applicantName: { $regex: search, $options: "i" } },
          { applicantEmail: { $regex: search, $options: "i" } },
        ],
      },
    ];
  }

  const result = await applications
    .find(query)
    .sort({ appliedAt: -1 })
    .toArray();

  res.send(result);
});

app.get("/applications/count", async (req, res) => {
  const query = {};
  const { applicantId } = req.query;

  if (applicantId) {
    // `user_id` keeps applications created before the rename readable.
    query.$or = [{ applicantId }, { user_id: applicantId }];
  }

  const result = await applications.countDocuments(query);

  res.send({ count: result });
});
//user
app.get("/user/:id/premium", async (req, res) => {
  const { id } = req.params;
  const query = { _id: new ObjectId(id) };
  const result = await users.findOne(query, { projection: { premium: 1 } });
  res.send(result);
});
// payments related api
app.post("/payment/checkout-verify", async (req, res) => {
  const { sessionId } = req.body;
  if (!sessionId) {
    res.send({ success: false, message: "session id failed" });
  }
  const { status, payment_status, customer_details, metadata, payment_intent } =
    await stripe.checkout.sessions.retrieve(sessionId);
  if (status === "complete" && payment_status === "paid") {
    const sessionQuery = { sessionId };

    const existingPayment = await payments.findOne({ sessionId });

    if (existingPayment) {
      return res.send({
        success: false,
        message: "Payment already verified",
      });
    }

    const payment = {
      sessionId,
      status,
      payment_status,
      customer_details,
      userId: metadata.userId,
      payment_date: new Date(),
      payment_intent,
    };
    const result = await payments.insertOne(payment);
    // update the user table
    const query = { _id: new ObjectId(metadata.userId) };
    const updatedDoc = {
      $set: {
        premium: true,
      },
    };
    const updateResult = await users.updateOne(query, updatedDoc);
    res.send({ success: true, result, updateResult });
    return;
  }
  res.send({ success: false, massage: "payment verification failed" });
});

app.listen(PORT, () => {
  console.log(`server is raining ${PORT}`);
});
