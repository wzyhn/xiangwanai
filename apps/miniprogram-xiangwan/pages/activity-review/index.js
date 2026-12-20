"use strict";
const {
  createActivityReviewPageDefinition,
  currentApiBaseUrl,
} = require("../../features/past-activities/review-page");
if (typeof Page === "function") Page(createActivityReviewPageDefinition());
module.exports = { createActivityReviewPageDefinition, currentApiBaseUrl };
