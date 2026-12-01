"use client";

import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from "react";
import { Barber, BarberService, getAllBarbers } from "@/data/barbers";
import { BookingCustomer, BookingCreateResponse, SelectedServiceItem } from "@/types/booking";
import { useAuth } from "@/context/AuthContext";
import {
  findConflictingSelectedService,
  formatServiceConflictMessage,
  isSameServiceIdentity,
} from "@/lib/bookingServiceRules";

interface OpenBookingOptions {
  barberSlug?: string;
  barberId?: string;
  serviceId?: string;
  serviceIds?: string[];
}

interface BookingContextType {
  isModalOpen: boolean;
  isAuthModalOpen: boolean;
  authSource: "booking" | "chatbot";
  authInitialTab: "login" | "register";
  step: 1 | 2 | 3 | 4 | 5;
  barbers: Barber[];
  selectedBarber: Barber | null;
  selectedService: BarberService | null; // Retrocompatibilidade (retorna o 1º serviço ou null)
  selectedServices: BarberService[]; // Lista com múltiplos serviços
  serviceConflictMessage: string | null;
  selectedDate: string; // YYYY-MM-DD
  selectedTime: string; // HH:mm
  selectedSlotMetadata: any;
  customer: BookingCustomer;
  bookingResult: BookingCreateResponse | null;
  isSubmitting: boolean;
  totalPrice: number;
  totalDurationMinutes: number;

  openBooking: (options?: OpenBookingOptions) => void;
  closeBooking: () => void;
  openAuthModal: (
    source?: "booking" | "chatbot",
    initialTab?: "login" | "register",
    onCustomSuccess?: () => void
  ) => void;
  closeAuthModal: () => void;
  onAuthSuccess: () => void;
  goToStep: (step: 1 | 2 | 3 | 4 | 5) => void;
  selectBarber: (barber: Barber) => void;
  selectService: (service: BarberService) => void; // Seleciona único serviço e avança
  addService: (service: BarberService) => boolean;
  removeService: (serviceId: string) => void;
  toggleService: (service: BarberService) => void;
  clearServices: () => void;
  clearServiceConflict: () => void;
  syncBarberServices: (barberId: string, services: BarberService[]) => void;
  selectDate: (dateStr: string) => void;
  selectTime: (timeStr: string, slotMetadata?: any) => void;
  updateCustomer: (customerData: Partial<BookingCustomer>) => void;
  submitBooking: () => Promise<BookingCreateResponse | null>;
  resetBooking: () => void;
}

const BookingContext = createContext<BookingContextType | undefined>(undefined);

function resolveBarberFromCatalog(
  catalog: Barber[],
  options?: { barberSlug?: string; barberId?: string }
): Barber | undefined {
  if (!options?.barberSlug && !options?.barberId) return undefined;
  const targetSlug = options.barberSlug === "neymar-aleffer" ? "aleffer-nunes" : options.barberSlug;
  const targetId = options.barberId === "neymar-aleffer" ? "aleffer-nunes" : options.barberId;
  return catalog.find((b) => (targetSlug ? b.slug === targetSlug : b.id === targetId));
}

export function BookingProvider({ children }: { children: React.ReactNode }) {
  const { member } = useAuth();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authSource, setAuthSource] = useState<"booking" | "chatbot">("booking");
  const [authInitialTab, setAuthInitialTab] = useState<"login" | "register">("login");
  const customAuthSuccessRef = useRef<(() => void) | undefined>(undefined);
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [barbers, setBarbers] = useState<Barber[]>(() => getAllBarbers());
  const barbersRef = useRef<Barber[]>(barbers);
  barbersRef.current = barbers;

  const [selectedBarber, setSelectedBarber] = useState<Barber | null>(null);
  const [selectedServices, setSelectedServices] = useState<BarberService[]>([]);
  const [serviceConflictMessage, setServiceConflictMessage] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [selectedTime, setSelectedTime] = useState<string>("");
  const [selectedSlotMetadata, setSelectedSlotMetadata] = useState<any>(null);
  const [customer, setCustomer] = useState<BookingCustomer>({
    name: "",
    phone: "",
    email: "",
    notes: "",
  });
  const [bookingResult, setBookingResult] = useState<BookingCreateResponse | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Guarda seleção pendente caso o visitante precise se autenticar antes de prosseguir
  const pendingOptionsRef = useRef<OpenBookingOptions | undefined>(undefined);

  // Sincroniza serviços/preços oficiais com /api/bookings/services
  const syncCatalog = useCallback(async () => {
    try {
      const res = await fetch("/api/bookings/services", { cache: "no-store" });
      const data = await res.json();
      if (data?.success && Array.isArray(data.data) && data.data.length > 0) {
        const liveBarbers: Barber[] = data.data;
        setBarbers(liveBarbers);
        barbersRef.current = liveBarbers;

        // Atualiza barbeiro e serviços já selecionados para manter preços/durações oficiais
        setSelectedBarber((prevBarber) => {
          if (!prevBarber) return prevBarber;
          const updatedBarber = liveBarbers.find((b) => b.id === prevBarber.id);
          if (!updatedBarber) return prevBarber;

          setSelectedServices((prevServices) =>
            prevServices
              .map((sel) => updatedBarber.services.find((ls) => isSameServiceIdentity(ls, sel)) || sel)
              .filter((sel) => updatedBarber.services.some((ls) => isSameServiceIdentity(ls, sel)))
          );
          return updatedBarber;
        });
      }
    } catch {
      // Fallback seguro mantido em barbersRef
    }
  }, []);

  useEffect(() => {
    syncCatalog();
  }, [syncCatalog]);

  const syncBarberServices = useCallback((barberId: string, services: BarberService[]) => {
    setBarbers((prev) =>
      prev.map((b) => (b.id === barberId ? { ...b, services } : b))
    );
    setSelectedBarber((prev) =>
      prev && prev.id === barberId ? { ...prev, services } : prev
    );
    setSelectedServices((prev) =>
      prev
        .map((sel) => services.find((ls) => isSameServiceIdentity(ls, sel)) || sel)
        .filter((sel) => services.some((ls) => isSameServiceIdentity(ls, sel)))
    );
  }, []);

  // Getter de retrocompatibilidade para o primeiro serviço
  const selectedService = selectedServices[0] || null;

  // Cálculos automáticos do conjunto de serviços
  const totalPrice = selectedServices.reduce((sum, s) => sum + (s.price || 0), 0);
  const totalDurationMinutes = selectedServices.reduce((sum, s) => sum + (s.durationMinutes || 35), 0);

  const resetBooking = useCallback(() => {
    setStep(1);
    setSelectedBarber(null);
    setSelectedServices([]);
    setServiceConflictMessage(null);
    setSelectedDate("");
    setSelectedTime("");
    setSelectedSlotMetadata(null);
    setBookingResult(null);
    setIsSubmitting(false);
  }, []);

  const executeOpenBooking = useCallback((options?: OpenBookingOptions) => {
    setBookingResult(null);
    setIsSubmitting(false);
    setServiceConflictMessage(null);

    // Atualiza catálogo em segundo plano para garantir preços mais recentes do Wix
    syncCatalog();

    if (options?.barberSlug || options?.barberId) {
      const barber = resolveBarberFromCatalog(barbersRef.current, options);

      if (barber) {
        setSelectedBarber(barber);

        if (options.serviceIds && options.serviceIds.length > 0) {
          const matched: BarberService[] = [];
          for (const targetId of options.serviceIds) {
            const found = barber.services.find(
              (s) => s.id === targetId || s.wixServiceId === targetId
            );
            if (
              found &&
              !matched.some((m) => isSameServiceIdentity(m, found)) &&
              !findConflictingSelectedService(found, matched)
            ) {
              matched.push(found);
            }
          }
          if (matched.length > 0) {
            setSelectedServices(matched.slice(0, 5));
            setStep(3);
            setIsModalOpen(true);
            return;
          }
        } else if (options.serviceId) {
          const service = barber.services.find(
            (s) => s.id === options.serviceId || s.wixServiceId === options.serviceId
          );
          if (service) {
            setSelectedServices([service]);
            setStep(3); // Vai direto para escolher a data
            setIsModalOpen(true);
            return;
          }
        }

        setStep(2); // Vai direto para escolher serviço
        setIsModalOpen(true);
        return;
      }
    }

    setStep(1);
    setIsModalOpen(true);
  }, [syncCatalog]);

  const openAuthModal = useCallback(
    (
      source: "booking" | "chatbot" = "booking",
      initialTab: "login" | "register" = "login",
      onCustomSuccess?: () => void
    ) => {
      setAuthSource(source);
      setAuthInitialTab(initialTab);
      customAuthSuccessRef.current = onCustomSuccess;
      setIsAuthModalOpen(true);
    },
    []
  );

  const closeAuthModal = useCallback(() => {
    setIsAuthModalOpen(false);
    customAuthSuccessRef.current = undefined;
  }, []);

  const onAuthSuccess = useCallback(() => {
    if (customAuthSuccessRef.current) {
      const cb = customAuthSuccessRef.current;
      customAuthSuccessRef.current = undefined;
      cb();
      return;
    }

    if (authSource === "chatbot") {
      // Notifica o chatbot para continuar a conversa de onde parou
      window.dispatchEvent(new CustomEvent("chatbotAuthCompleted"));
      return;
    }

    const pending = pendingOptionsRef.current;
    pendingOptionsRef.current = undefined;
    executeOpenBooking(pending);
  }, [authSource, executeOpenBooking]);

  const openBooking = useCallback((options?: OpenBookingOptions) => {
    // 02 — LOGIN OBRIGATÓRIO ANTES DO AGENDAMENTO
    // Se o usuário não estiver autenticado no Wix Members, abre o modal de autenticação
    if (!member) {
      pendingOptionsRef.current = options;
      setAuthSource("booking");
      // Salva no sessionStorage para persistir mesmo em recarregamentos ou redirecionamento OAuth
      if (typeof window !== "undefined" && options) {
        try {
          sessionStorage.setItem("leo_pending_booking_options", JSON.stringify(options));
        } catch {}
      }
      setIsAuthModalOpen(true);
      return;
    }

    executeOpenBooking(options);
  }, [member, executeOpenBooking]);

  // Recupera fluxo pendente após redirecionamento de login (OAuth ou reload)
  useEffect(() => {
    if (member && typeof window !== "undefined") {
      const resume = sessionStorage.getItem("leo_resume_booking_after_login");
      const savedOptions = sessionStorage.getItem("leo_pending_booking_options");
      if (resume) {
        sessionStorage.removeItem("leo_resume_booking_after_login");
        sessionStorage.removeItem("leo_pending_booking_options");
        let parsedOptions: OpenBookingOptions | undefined = undefined;
        if (savedOptions) {
          try {
            parsedOptions = JSON.parse(savedOptions);
          } catch {}
        }
        executeOpenBooking(parsedOptions);
      }
    }
  }, [member, executeOpenBooking]);

  const closeBooking = useCallback(() => {
    setIsModalOpen(false);
  }, []);

  const goToStep = useCallback((newStep: 1 | 2 | 3 | 4 | 5) => {
    setStep(newStep);
  }, []);

  const selectBarber = useCallback((barber: Barber) => {
    setSelectedBarber(barber);
    // Preserva apenas serviços que também pertencem ao novo barbeiro,
    // atualizando-os para os preços e definições oficiais do novo profissional
    setSelectedServices((prev) =>
      prev
        .map((s) => barber.services.find((bs) => isSameServiceIdentity(bs, s)))
        .filter((s): s is BarberService => Boolean(s))
    );
    setServiceConflictMessage(null);
    setSelectedTime("");
    setSelectedSlotMetadata(null);
    setStep(2);
  }, []);

  // Seleciona um único serviço e avança (para compatibilidade rápida)
  const selectService = useCallback((service: BarberService) => {
    setSelectedServices([service]);
    setServiceConflictMessage(null);
    setSelectedTime("");
    setSelectedSlotMetadata(null);
    setStep(3);
  }, []);

  // Adiciona serviço ao pacote (limite de 5 e proteção contra sobreposição combo/avulso)
  const addService = useCallback((service: BarberService): boolean => {
    let added = false;
    setSelectedServices((prev) => {
      if (prev.some((s) => isSameServiceIdentity(s, service))) return prev;
      if (prev.length >= 5) return prev;
      const conflict = findConflictingSelectedService(service, prev);
      if (conflict) {
        setServiceConflictMessage(
          formatServiceConflictMessage(
            service.name,
            conflict.conflictingService.name,
            conflict.overlappingComponents
          )
        );
        return prev;
      }
      setServiceConflictMessage(null);
      added = true;
      return [...prev, service];
    });
    if (added) {
      setSelectedTime("");
      setSelectedSlotMetadata(null);
    }
    return added;
  }, []);

  // Remove serviço do pacote
  const removeService = useCallback((serviceId: string) => {
    setSelectedServices((prev) => prev.filter((s) => s.id !== serviceId && s.wixServiceId !== serviceId));
    setServiceConflictMessage(null);
    setSelectedTime("");
    setSelectedSlotMetadata(null);
  }, []);

  // Alterna seleção de serviço
  const toggleService = useCallback((service: BarberService) => {
    setSelectedServices((prev) => {
      const exists = prev.some((s) => isSameServiceIdentity(s, service));
      if (exists) {
        setServiceConflictMessage(null);
        return prev.filter((s) => !isSameServiceIdentity(s, service));
      }
      if (prev.length >= 5) {
        return prev; // Limite de 5 serviços
      }
      const conflict = findConflictingSelectedService(service, prev);
      if (conflict) {
        setServiceConflictMessage(
          formatServiceConflictMessage(
            service.name,
            conflict.conflictingService.name,
            conflict.overlappingComponents
          )
        );
        return prev;
      }
      setServiceConflictMessage(null);
      return [...prev, service];
    });
    setSelectedTime("");
    setSelectedSlotMetadata(null);
  }, []);

  const clearServices = useCallback(() => {
    setSelectedServices([]);
    setServiceConflictMessage(null);
    setSelectedTime("");
    setSelectedSlotMetadata(null);
  }, []);

  const clearServiceConflict = useCallback(() => {
    setServiceConflictMessage(null);
  }, []);

  const selectDate = useCallback((dateStr: string) => {
    setSelectedDate(dateStr);
    setSelectedTime(""); // Limpa horário ao trocar de data
    setSelectedSlotMetadata(null);
    setStep(4);
  }, []);

  const selectTime = useCallback((timeStr: string, slotMetadata?: any) => {
    setSelectedTime(timeStr);
    setSelectedSlotMetadata(slotMetadata || null);
    setStep(5);
  }, []);

  const updateCustomer = useCallback((customerData: Partial<BookingCustomer>) => {
    setCustomer((prev) => ({ ...prev, ...customerData }));
  }, []);

  const submitBooking = useCallback(async (): Promise<BookingCreateResponse | null> => {
    if (!selectedBarber || selectedServices.length === 0 || !selectedDate || !selectedTime) {
      return null;
    }
    if (isSubmitting) {
      return null;
    }

    setIsSubmitting(true);
    setBookingResult(null);

    const primaryService = selectedServices[0];
    const servicesPayload: SelectedServiceItem[] = selectedServices.map((s) => ({
      id: s.id,
      wixServiceId: s.wixServiceId,
      name: s.name,
      price: s.price,
      durationMinutes: s.durationMinutes,
      category: s.category,
      formattedPrice: s.formattedPrice,
    }));

    try {
      const res = await fetch("/api/bookings/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          barberId: selectedBarber.id,
          barberSlug: selectedBarber.slug,
          barberName: selectedBarber.name,
          serviceId: primaryService.wixServiceId || primaryService.id,
          serviceName: selectedServices.map((s) => s.name).join(" + "),
          servicePrice: totalPrice,
          serviceDuration: totalDurationMinutes,
          services: servicesPayload,
          totalPrice,
          totalDuration: totalDurationMinutes,
          date: selectedDate,
          time: selectedTime,
          endTime: selectedSlotMetadata?.endTime,
          slotMetadata: selectedSlotMetadata,
          customer,
        }),
      });

      const data: BookingCreateResponse = await res.json();
      setBookingResult(data);
      return data;
    } catch (err) {
      console.error("[SUBMIT BOOKING ERROR]", err);
      const fallbackResult: BookingCreateResponse = {
        success: false,
        status: "ERROR",
        message: "Ocorreu um erro ao enviar a reserva. Verifique sua conexão.",
        directWixUrl: primaryService.bookingUrl,
      };
      setBookingResult(fallbackResult);
      return fallbackResult;
    } finally {
      setIsSubmitting(false);
    }
  }, [
    selectedBarber,
    selectedServices,
    totalPrice,
    totalDurationMinutes,
    selectedDate,
    selectedTime,
    selectedSlotMetadata,
    customer,
    isSubmitting,
  ]);

  // Previne rolagem de fundo quando modal estiver aberto
  useEffect(() => {
    if (isModalOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isModalOpen]);

  // Fecha modal com a tecla ESC
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isAuthModalOpen) {
          closeAuthModal();
        } else if (isModalOpen) {
          closeBooking();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isModalOpen, isAuthModalOpen, closeBooking, closeAuthModal]);

  return (
    <BookingContext.Provider
      value={{
        isModalOpen,
        isAuthModalOpen,
        authSource,
        authInitialTab,
        step,
        barbers,
        selectedBarber,
        selectedService,
        selectedServices,
        serviceConflictMessage,
        selectedDate,
        selectedTime,
        selectedSlotMetadata,
        customer,
        bookingResult,
        isSubmitting,
        totalPrice,
        totalDurationMinutes,
        openBooking,
        closeBooking,
        openAuthModal,
        closeAuthModal,
        onAuthSuccess,
        goToStep,
        selectBarber,
        selectService,
        addService,
        removeService,
        toggleService,
        clearServices,
        clearServiceConflict,
        syncBarberServices,
        selectDate,
        selectTime,
        updateCustomer,
        submitBooking,
        resetBooking,
      }}
    >
      {children}
    </BookingContext.Provider>
  );
}

export function useBooking() {
  const context = useContext(BookingContext);
  if (!context) {
    throw new Error("useBooking must be used within a BookingProvider");
  }
  return context;
}

