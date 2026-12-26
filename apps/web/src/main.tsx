import { Toaster } from "@nakama/ui/toaster";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import {
  ServiceWorkerUpdatePrompt,
  ServiceWorkerUpdateProvider,
} from "@/components/ServiceWorkerUpdatePrompt";
import { ThemeProvider } from "@/context/theme-context";
import { installClientErrorHandlers } from "@/lib/client-errors";
import { App } from "./App";
import "./index.css";

installClientErrorHandlers();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <ThemeProvider>
        <TooltipProvider>
          <ServiceWorkerUpdateProvider>
            <App />
            <Toaster />
            <ServiceWorkerUpdatePrompt />
          </ServiceWorkerUpdateProvider>
        </TooltipProvider>
      </ThemeProvider>
    </BrowserRouter>
  </StrictMode>
);
