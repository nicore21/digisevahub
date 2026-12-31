// Service catalog. Prices in paise per plan. Tools run in the browser on
// files the user uploads themselves; orders are requests admin processes manually.
// No personal-data lookup services are offered.

export const PLANS = {
  free:     { key: "free",     name: "Free",     pricePaise: 0,      days: 0 },
  pro:      { key: "pro",      name: "Pro",      pricePaise: 49900,  days: 30 },
  premium:  { key: "premium",  name: "Premium",  pricePaise: 99900,  days: 30 },
  business: { key: "business", name: "Business", pricePaise: 199900, days: 30 },
};
export const PLAN_KEYS = Object.keys(PLANS);

const free = { free: 0, pro: 0, premium: 0, business: 0 };
const p = (free_, pro, premium, business) => ({ free: free_, pro, premium, business });

export const SERVICES = [
  // ---- Print Services (browser tools, free) ----
  { key: "aadhaar-pvc-layout", name: "Aadhaar Print (PVC Layout)", category: "Print Services", type: "tool", tool: "pvc-layout", desc: "Customer ke e-Aadhaar ko card size print layout me set karein.", prices: free },
  { key: "pan-pvc-layout", name: "PAN Print (PVC Layout)", category: "Print Services", type: "tool", tool: "pvc-layout", desc: "e-PAN PDF/image ko PVC card size me print karein.", prices: free },
  { key: "voter-pvc-layout", name: "Voter ID Print (PVC Layout)", category: "Print Services", type: "tool", tool: "pvc-layout", desc: "e-EPIC ko card size colour print layout me set karein.", prices: free },
  { key: "ration-pvc-layout", name: "Ration Card Print Layout", category: "Print Services", type: "tool", tool: "pvc-layout", desc: "Ration card document ko card size print ke liye taiyaar karein.", prices: free },
  { key: "ayushman-pvc-layout", name: "Ayushman Card Print Layout", category: "Print Services", type: "tool", tool: "pvc-layout", desc: "Ayushman / PMJAY card ko PVC layout me print karein.", prices: free },
  { key: "dl-pvc-layout", name: "Driving Licence Print Layout", category: "Print Services", type: "tool", tool: "pvc-layout", desc: "DL document ko card size print layout me set karein.", prices: free },

  // ---- PDF Tools (browser tools, free) ----
  { key: "pdf-merge", name: "Merge PDF", category: "PDF Tools", type: "tool", tool: "pdf-merge", desc: "Kai PDF files ko ek PDF me jodein.", prices: free },
  { key: "pdf-split", name: "Split PDF", category: "PDF Tools", type: "tool", tool: "pdf-split", desc: "PDF ke chune hue pages alag nikalein.", prices: free },
  { key: "image-to-pdf", name: "Image to PDF", category: "PDF Tools", type: "tool", tool: "image-to-pdf", desc: "Photos ko ek PDF file me badlein.", prices: free },
  { key: "pdf-compress", name: "Compress PDF", category: "PDF Tools", type: "tool", tool: "pdf-compress", desc: "PDF ko dobara save karke size kam karne ki koshish karein.", prices: free },

  // ---- Photo Tools (browser tools, free) ----
  { key: "passport-photo", name: "Passport Photo Maker", category: "Photo Tools", type: "tool", tool: "passport-photo", desc: "35x45mm passport photo ki 8 wali sheet banayein.", prices: free },
  { key: "photo-resize", name: "Photo Resize (KB)", category: "Photo Tools", type: "tool", tool: "photo-resize", desc: "Online form ke liye photo ko target KB tak resize karein.", prices: free },
  { key: "signature-resize", name: "Signature Resize (KB)", category: "Photo Tools", type: "tool", tool: "signature-resize", desc: "Signature image ko form ke size/KB me set karein.", prices: free },
  { key: "image-compress", name: "Image Compress / Convert", category: "Photo Tools", type: "tool", tool: "image-compress", desc: "Image ka size kam karein, JPG/PNG me badlein.", prices: free },
  { key: "qr-generator", name: "QR Code Generator", category: "Photo Tools", type: "tool", tool: "qr-generator", desc: "Text ya link ka QR code banayein.", prices: free },
  { key: "stamp-maker", name: "Stamp Maker", category: "Photo Tools", type: "tool", tool: "stamp-maker", desc: "Shop ke naam ki gol mohar (stamp) image banayein.", prices: free },

  // ---- Card Orders (paid, admin processes manually) ----
  { key: "aadhaar-pvc-order", name: "Aadhaar PVC Card Order", category: "Card Orders", type: "order", desc: "Physical PVC card order request. Admin manually process karega.", prices: p(8000, 6000, 4500, 3500) },
  { key: "pan-pvc-order", name: "PAN PVC Card Order", category: "Card Orders", type: "order", desc: "PAN card PVC print order request.", prices: p(8000, 6000, 4500, 3500) },
  { key: "voter-pvc-order", name: "Voter ID PVC Card Order", category: "Card Orders", type: "order", desc: "Voter ID PVC card order request.", prices: p(8000, 6000, 4500, 3500) },
  { key: "ration-pvc-order", name: "Ration Card PVC Order", category: "Card Orders", type: "order", desc: "Ration card PVC print order request.", prices: p(8000, 6000, 4500, 3500) },
  { key: "ayushman-pvc-order", name: "Ayushman PVC Card Order", category: "Card Orders", type: "order", desc: "Ayushman card PVC print order request.", prices: p(8000, 6000, 4500, 3500) },
  { key: "dl-pvc-order", name: "Driving Licence PVC Order", category: "Card Orders", type: "order", desc: "DL PVC card print order request.", prices: p(8000, 6000, 4500, 3500) },

  // ---- Apply Services (paid requests, admin processes manually) ----
  { key: "pan-apply", name: "PAN Apply (New)", category: "Apply Services", type: "order", desc: "Naya PAN card apply request. Documents admin ko bhejne honge.", prices: p(25000, 20000, 17000, 15000) },
  { key: "pan-correction", name: "PAN Correction", category: "Apply Services", type: "order", desc: "PAN card me naam/photo correction request.", prices: p(20000, 16000, 14000, 12000) },
  { key: "voter-apply", name: "Voter ID Apply (Form 6)", category: "Apply Services", type: "order", desc: "Naya voter card apply karne me madad ki request.", prices: p(10000, 8000, 6000, 5000) },
  { key: "udyam-apply", name: "Udyam Registration", category: "Apply Services", type: "order", desc: "MSME / Udyam registration request.", prices: p(15000, 12000, 10000, 8000) },
];

export const CATEGORIES = [...new Set(SERVICES.map((s) => s.category))];
export const getService = (key) => SERVICES.find((s) => s.key === key) || null;
