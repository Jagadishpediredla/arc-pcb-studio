import React from "react";
import {
  ArrowLeft,
  ShoppingBag,
  Heart,
  ShoppingCart,
  ClipboardList,
  Cpu,
  ChevronRight,
  LogOut,
  User as UserIcon,
  LogIn,
} from "lucide-react";
import { ShippingAddress, StoredOrder, NormalizedProduct } from "../../services/ecommerce";
import { CartItem, User } from "./web/storefrontTypes";
import { ProfileAddressesSection } from "./ProfileAddressesSection";

interface ProfileFullPageViewProps {
  onBack: () => void;
  user: User | null;
  isProfileAddressEditing: boolean;
  setIsProfileAddressEditing: (val: boolean) => void;
  editingAddressId: string | null;
  setEditingAddressId: (val: string | null) => void;
  addressForm: Partial<ShippingAddress>;
  setAddressForm: React.Dispatch<React.SetStateAction<Partial<ShippingAddress>>>;
  handleGpsAutofill: () => Promise<void>;
  isLocatingGps: boolean;
  gpsStatusText: string;
  handleSaveAddress: () => Promise<boolean | void>;
  handleEditAddress: (addr: ShippingAddress) => void;
  handleDeleteAddress: (addrId: string) => Promise<void>;
  savedAddresses: ShippingAddress[];
  userOrders: StoredOrder[];
  wishlistProducts: NormalizedProduct[];
  wishlistIds: string[];
  cart: CartItem[];
  handleOpenCart: () => void;
  handleGoogleSignIn: () => Promise<void>;
  handleSignOut: () => Promise<void>;
  setIsOrdersOpen: (val: boolean) => void;
  setIsWishlistOpen: (val: boolean) => void;
  bomCount: number;
  onOpenBom: () => void;
}

export const ProfileFullPageView: React.FC<ProfileFullPageViewProps> = ({
  onBack,
  user,
  isProfileAddressEditing,
  setIsProfileAddressEditing,
  editingAddressId,
  setEditingAddressId,
  addressForm,
  setAddressForm,
  handleGpsAutofill,
  isLocatingGps,
  gpsStatusText,
  handleSaveAddress,
  handleEditAddress,
  handleDeleteAddress,
  savedAddresses,
  userOrders,
  wishlistProducts,
  wishlistIds,
  cart,
  handleOpenCart,
  handleGoogleSignIn,
  handleSignOut,
  setIsOrdersOpen,
  setIsWishlistOpen,
  bomCount,
  onOpenBom,
}) => {
  const favCount = wishlistProducts.length || wishlistIds.length;
  const cartQty = cart.reduce((acc, i) => acc + i.qty, 0);

  const quickTiles = (
    <div className="grid grid-cols-4 gap-2 sm:gap-3 w-full md:w-auto">
      <button
        type="button"
        onClick={() => setIsOrdersOpen(true)}
        className="p-3 sm:px-4 rounded-xl bg-card hover:bg-card-hover flex flex-col items-center justify-center text-center transition-all border-0 cursor-pointer shadow-sm group"
      >
        <ShoppingBag className="w-4 h-4 text-text-secondary group-hover:text-text-primary transition-colors" />
        <span className="text-sm font-bold text-text-primary mt-1">{userOrders.length}</span>
        <span className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">Orders</span>
      </button>

      <button
        type="button"
        onClick={onOpenBom}
        className="p-3 sm:px-4 rounded-xl bg-card hover:bg-card-hover flex flex-col items-center justify-center text-center transition-all border-0 cursor-pointer shadow-sm group"
      >
        <ClipboardList className="w-4 h-4 text-sky-400 transition-colors" />
        <span className="text-sm font-bold text-text-primary mt-1">{bomCount}</span>
        <span className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">BOM</span>
      </button>

      <button
        type="button"
        onClick={() => setIsWishlistOpen(true)}
        className="p-3 sm:px-4 rounded-xl bg-card hover:bg-card-hover flex flex-col items-center justify-center text-center transition-all border-0 cursor-pointer shadow-sm group"
      >
        <Heart className="w-4 h-4 text-rose-500 transition-colors" />
        <span className="text-sm font-bold text-text-primary mt-1">{favCount}</span>
        <span className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">Favorites</span>
      </button>

      <button
        type="button"
        onClick={handleOpenCart}
        className="p-3 sm:px-4 rounded-xl bg-card hover:bg-card-hover flex flex-col items-center justify-center text-center transition-all border-0 cursor-pointer shadow-sm group"
      >
        <ShoppingCart className="w-4 h-4 text-emerald-400 transition-colors" />
        <span className="text-sm font-bold text-text-primary mt-1">{cartQty}</span>
        <span className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">Cart</span>
      </button>
    </div>
  );

  return (
    <div className="w-full min-h-screen bg-app text-text-primary flex flex-col">
      {/* Top Navigation Bar */}
      <div className="sticky top-0 z-30 bg-app px-4 sm:px-8 py-3.5 flex items-center justify-between shadow-card">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="w-9 h-9 rounded-xl bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center transition-all border-0 cursor-pointer shadow-sm"
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <h1 className="text-sm sm:text-base font-bold text-text-primary tracking-tight leading-none">
            Account & Profile
          </h1>
        </div>
        {user && (
          <button
            type="button"
            onClick={handleSignOut}
            className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated text-text-secondary hover:text-accent-rose text-xs font-semibold flex items-center gap-1.5 border-0 cursor-pointer transition-all shadow-sm"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        )}
      </div>

      {/* Main Container */}
      <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-6">
        {user ? (
          <div className="p-5 sm:p-6 rounded-2xl bg-panel shadow-card border-0 flex flex-col md:flex-row items-start md:items-center justify-between gap-5">
            <div className="flex items-center gap-4">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || "User"}
                  className="w-16 h-16 rounded-2xl object-cover shadow-md shrink-0"
                />
              ) : (
                <div className="w-16 h-16 rounded-2xl bg-card flex items-center justify-center text-text-secondary shrink-0">
                  <UserIcon className="w-8 h-8" />
                </div>
              )}
              <div className="min-w-0">
                <h2 className="text-lg sm:text-xl font-bold text-text-primary truncate">
                  {user.displayName || "Hardware Maker"}
                </h2>
                <p className="text-xs sm:text-sm text-text-secondary truncate mt-0.5">
                  {user.email}
                </p>
              </div>
            </div>
            {quickTiles}
          </div>
        ) : (
          <div className="p-5 sm:p-6 rounded-2xl bg-panel shadow-card border-0 flex flex-col md:flex-row items-start md:items-center justify-between gap-5">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-xl bg-card text-text-secondary flex items-center justify-center shrink-0">
                <UserIcon className="w-6 h-6" />
              </div>
              <button
                type="button"
                onClick={handleGoogleSignIn}
                className="px-4 py-2 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold flex items-center gap-2 border-0 cursor-pointer shadow-card"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
            </div>
            {quickTiles}
          </div>
        )}

        {user && (
          <ProfileAddressesSection
            user={user}
            isProfileAddressEditing={isProfileAddressEditing}
            setIsProfileAddressEditing={setIsProfileAddressEditing}
            editingAddressId={editingAddressId}
            setEditingAddressId={setEditingAddressId}
            addressForm={addressForm}
            setAddressForm={setAddressForm}
            handleGpsAutofill={handleGpsAutofill}
            isLocatingGps={isLocatingGps}
            gpsStatusText={gpsStatusText}
            handleSaveAddress={handleSaveAddress}
            handleEditAddress={handleEditAddress}
            handleDeleteAddress={handleDeleteAddress}
            savedAddresses={savedAddresses}
          />
        )}

        <div className="p-4 sm:p-5 rounded-2xl bg-panel shadow-card border-0">
          <a
            href="/electronics/activate"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-between gap-3 text-text-primary no-underline group"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-card flex items-center justify-center text-text-primary shrink-0">
                <Cpu className="w-5 h-5" />
              </div>
              <h5 className="text-xs font-bold text-text-primary group-hover:text-primary-bright transition-colors">
                Arc Controller Activation
              </h5>
            </div>
            <ChevronRight className="w-4 h-4 text-text-secondary shrink-0" />
          </a>
        </div>
      </div>
    </div>
  );
};
