import express from "express";
import axios from "axios";
import admin from "firebase-admin";
import { db } from "../firebaseAdmin.js";

const router = express.Router();


router.post("/initiate", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const idToken = authHeader.split("Bearer ")[1];
    const decodedToken = await admin.auth().verifyIdToken(idToken);

    const uid = decodedToken.uid;
    const email = decodedToken.email;

    const tx_ref = `zenithcv-sub-${Date.now()}`;

    
    const userDoc = await db.collection("users").doc(uid).get();
    if (userDoc.exists && userDoc.data().subscriptionStatus === "active") {
      return res.status(400).json({ message: "You already have an active subscription." });
    }

    const response = await axios.post(
      "https://api.flutterwave.com/v3/payments",
      {
        tx_ref,
        amount: 3000,
        currency: "NGN",
        redirect_url: "http://localhost:5173/payment-success",
        payment_plan: process.env.FLW_PLAN_ID,
        customer: { email },
        meta: { uid },
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.FLW_SECRET_KEY}`,
          "Content-Type": "application/json",
        },
      }
    );

    res.json({ link: response.data.data.link });
  } catch (error) {
    console.error("Initiate payment error:", error.response?.data || error.message);
    res.status(500).json({ message: "Subscription initiation failed" });
  }
});

// Verify payment after redirect
router.post("/verify-payment", async (req, res) => {
  const { userId, transactionId } = req.body;

  if (!userId || !transactionId) {
    return res.status(400).json({ message: "userId and transactionId required" });
  }

  try {
    console.log("Verifying payment:", { userId, transactionId });

    const response = await axios.get(
      `https://api.flutterwave.com/v3/transactions/${transactionId}/verify`,
      {
        headers: { Authorization: `Bearer ${process.env.FLW_SECRET_KEY}` },
      }
    );

    const paymentData = response.data.data;
    console.log("Flutterwave paymentData:", paymentData);

    if (paymentData.status === "successful") {
      const uid = paymentData.meta?.uid || userId;

      await db.collection("users").doc(uid).set(
        {
          plan: "pro",
          subscriptionStatus: "active",
          subscriptionId: paymentData.id,
          subscribedAt: new Date(),
        },
        { merge: true }
      );

      return res.json({ success: true });
    }

    res.status(400).json({ message: "Payment not successful" });
  } catch (error) {
    console.error("Verify payment error:", error.response?.data || error.message);
    res.status(500).json({ message: "Payment verification failed" });
  }
});

// Webhook for Flutterwave
router.post("/webhook", async (req, res) => {
  const event = req.body;
  console.log("Webhook received:", JSON.stringify(event, null, 2));

  try {
    if (event.event === "charge.completed" && event.data.status === "successful") {
      const uid = event.data.meta?.uid;
      if (uid) {
        await db.collection("users").doc(uid).set(
          { subscriptionStatus: "active", lastRenewalDate: new Date() },
          { merge: true }
        );
      }
    }

    if (event.event === "subscription.cancelled") {
      const uid = event.data.meta?.uid;
      if (uid) {
        await db.collection("users").doc(uid).set(
          { plan: "free", subscriptionStatus: "cancelled" },
          { merge: true }
        );
      }
    }

    res.sendStatus(200);
  } catch (error) {
    console.error("Webhook error:", error);
    res.sendStatus(500);
  }
});

// Cancel subscription
router.post("/cancel", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const idToken = authHeader.split("Bearer ")[1];
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    const uid = decodedToken.uid;

    const userDoc = await db.collection("users").doc(uid).get();
    const subscriptionId = userDoc.data()?.subscriptionId;

    if (!subscriptionId) {
      return res.status(400).json({ message: "No subscription found." });
    }

    await axios.put(
      `https://api.flutterwave.com/v3/subscriptions/${subscriptionId}/cancel`,
      {},
      { headers: { Authorization: `Bearer ${process.env.FLW_SECRET_KEY}` } }
    );

    await db.collection("users").doc(uid).set(
      { plan: "free", subscriptionStatus: "cancelled" },
      { merge: true }
    );

    res.json({ message: "Subscription cancelled successfully." });
  } catch (error) {
    console.error("Cancel subscription error:", error.response?.data || error.message);
    res.status(500).json({ message: "Cancellation failed" });
  }
});

export default router;