import React from "react";
import ReactDOM from "react-dom/client";
import "./style.css";

// Legacy Student Web opens registration; /student remains the class portal.
const pathname=window.location.pathname.replace(/\/$/,"");
if (pathname==="/student-web" ) {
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
