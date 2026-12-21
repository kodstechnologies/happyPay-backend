


import axios from "axios";

import {
    MTALKZ_API_KEY,
    MTALKZ_SENDER_ID,
    MTALKZ_PE_ID,
    MTALKZ_TEMPLATE_ID,
} from "../config/index.js";

const MTALKZ_API_URL = "https://msgn.mtalkz.com/api";

const sendSMS = async (
    mobileNumber,
    message,
    templateId = MTALKZ_TEMPLATE_ID
) => {
    try {
        // Validate configuration
        if (!MTALKZ_API_KEY) {
            throw new Error("mTalkz API key is missing");
        }

        if (!MTALKZ_SENDER_ID) {
            throw new Error("mTalkz Sender ID is missing");
        }

        if (!MTALKZ_PE_ID || !templateId) {
            throw new Error("DLT Entity ID or Template ID is missing");
        }

        if (!mobileNumber || !message) {
            throw new Error("Mobile number and message are required");
        }

        // Support single or multiple mobile numbers
        const numbers = Array.isArray(mobileNumber)
            ? mobileNumber.join(",")
            : String(mobileNumber);

        // mTalkz API payload
        const payload = {
            apikey: MTALKZ_API_KEY,
            senderid: MTALKZ_SENDER_ID,
            number: numbers,
            message: message,
            format: "json",
            pe_id: MTALKZ_PE_ID,
            template_id: templateId,
        };

        const response = await axios.post(
            MTALKZ_API_URL,
            payload,
            {
                headers: {
                    "Content-Type": "application/json",
                },
                timeout: 20000,
            }
        );

        const result = response.data;

        console.log("mTalkz SMS Response:", result);

        // Check provider response
        if (result?.status !== "OK") {
            throw new Error(
                result?.message || "mTalkz SMS submission failed"
            );
        }

        return result;

    } catch (error) {
        console.error(
            "mTalkz SMS Error:",
            error.response?.data || error.message
        );

        throw error;
    }
};

export default sendSMS;
