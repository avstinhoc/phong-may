import React from "react";
import ReactDOM from "react-dom/client";
import "./style.css";

// Existing student links continue to work, but only open PC registration.
const pathname=window.location.pathname.replace(/\/$/,"");
if (pathname==="/student-web" || pathname==="/student") {
  const url=new URL(window.location.href);
  url.pathname="/register";
  url.searchParams.delete("mode");
  url.searchParams.delete("classroom");
  window.location.replace(url.toString());
} else {
  const App=React.lazy(()=>import("./App.jsx"));
  ReactDOM.createRoot(document.getElementById("root")).render(
    <React.StrictMode><React.Suspense fallback={<div className="center-screen">Đang tải hệ thống...</div>}><App/></React.Suspense></React.StrictMode>
  );
}
