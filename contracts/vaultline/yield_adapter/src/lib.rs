//! VaultlineYieldAdapter: an ERC-4626-style share vault over a single Stellar
//! asset, matching the deposit/withdraw/preview shape of DeFindex vaults.
//!
//! On testnet there is no live Blend/DeFindex market for our demo USDC, so the
//! admin can call `accrue_demo_yield` to move real tokens into the pool. That
//! raises the value of every share exactly as strategy yield would; nothing is
//! faked in the accounting, only the source of the yield.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AdapterError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    InsufficientShares = 4,
    ArithmeticOverflow = 5,
    EmptyPool = 6,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Asset,
    TotalShares,
    Shares(Address),
}

#[contractevent(topics = ["adapter_deposit"])]
pub struct DepositEvent {
    #[topic]
    pub from: Address,
    pub assets: i128,
    pub shares: i128,
}

#[contractevent(topics = ["adapter_withdraw"])]
pub struct WithdrawEvent {
    #[topic]
    pub owner: Address,
    pub to: Address,
    pub assets: i128,
    pub shares: i128,
}

#[contractevent(topics = ["adapter_yield"])]
pub struct YieldEvent {
    pub amount: i128,
    pub total_assets: i128,
}

/// The interface Vaultline expects from any yield strategy. A DeFindex vault
/// wrapper implementing these calls can replace this adapter without changing
/// the Vaultline contract.
pub trait YieldStrategy {
    fn deposit(env: Env, from: Address, amount: i128) -> i128;
    fn withdraw(env: Env, owner: Address, to: Address, shares: i128) -> i128;
    fn withdraw_assets(env: Env, owner: Address, to: Address, assets: i128) -> i128;
    fn preview_assets(env: Env, shares: i128) -> i128;
    fn preview_shares_ceil(env: Env, assets: i128) -> i128;
    fn total_assets(env: Env) -> i128;
    fn total_shares(env: Env) -> i128;
    fn shares_of(env: Env, owner: Address) -> i128;
}

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 120 * DAY_LEDGERS;

fn err(env: &Env, e: AdapterError) -> ! {
    panic_with_error!(env, e)
}

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

fn asset(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Asset)
        .unwrap_or_else(|| err(env, AdapterError::NotInitialized))
}

fn admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| err(env, AdapterError::NotInitialized))
}

fn get_total_shares(env: &Env) -> i128 {
    env.storage().instance().get(&DataKey::TotalShares).unwrap_or(0)
}

fn get_shares(env: &Env, who: &Address) -> i128 {
    let key = DataKey::Shares(who.clone());
    let v = env.storage().persistent().get(&key).unwrap_or(0);
    if v != 0 {
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }
    v
}

fn set_shares(env: &Env, who: &Address, v: i128) {
    let key = DataKey::Shares(who.clone());
    env.storage().persistent().set(&key, &v);
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn pool_assets(env: &Env) -> i128 {
    token::Client::new(env, &asset(env)).balance(&env.current_contract_address())
}

fn mul_div_floor(env: &Env, a: i128, b: i128, d: i128) -> i128 {
    if d == 0 {
        err(env, AdapterError::EmptyPool)
    }
    a.checked_mul(b)
        .and_then(|x| x.checked_div(d))
        .unwrap_or_else(|| err(env, AdapterError::ArithmeticOverflow))
}

fn mul_div_ceil(env: &Env, a: i128, b: i128, d: i128) -> i128 {
    if d == 0 {
        err(env, AdapterError::EmptyPool)
    }
    let p = a
        .checked_mul(b)
        .unwrap_or_else(|| err(env, AdapterError::ArithmeticOverflow));
    let q = p / d;
    if p % d != 0 {
        q.checked_add(1)
            .unwrap_or_else(|| err(env, AdapterError::ArithmeticOverflow))
    } else {
        q
    }
}

fn burn_and_send(env: &Env, owner: &Address, to: &Address, shares: i128, assets: i128) {
    let held = get_shares(env, owner);
    if shares > held {
        err(env, AdapterError::InsufficientShares)
    }
    set_shares(env, owner, held - shares);
    let total = get_total_shares(env)
        .checked_sub(shares)
        .unwrap_or_else(|| err(env, AdapterError::ArithmeticOverflow));
    env.storage().instance().set(&DataKey::TotalShares, &total);
    token::Client::new(env, &asset(env)).transfer(&env.current_contract_address(), to, &assets);
    WithdrawEvent {
        owner: owner.clone(),
        to: to.clone(),
        assets,
        shares,
    }
    .publish(env);
}

#[contract]
pub struct VaultlineYieldAdapter;

#[contractimpl]
impl VaultlineYieldAdapter {
    pub fn initialize(env: Env, admin: Address, asset: Address) {
        if env.storage().instance().has(&DataKey::Asset) {
            err(&env, AdapterError::AlreadyInitialized)
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Asset, &asset);
        env.storage().instance().set(&DataKey::TotalShares, &0i128);
        bump(&env);
    }

    pub fn asset(env: Env) -> Address {
        asset(&env)
    }

    /// Demo-only: the admin moves `amount` real tokens into the pool, raising
    /// the value of every outstanding share (simulated strategy yield).
    pub fn accrue_demo_yield(env: Env, amount: i128) {
        if amount <= 0 {
            err(&env, AdapterError::InvalidAmount)
        }
        let a = admin(&env);
        a.require_auth();
        token::Client::new(&env, &asset(&env)).transfer(&a, &env.current_contract_address(), &amount);
        bump(&env);
        YieldEvent {
            amount,
            total_assets: pool_assets(&env),
        }
        .publish(&env);
    }
}

#[contractimpl]
impl YieldStrategy for VaultlineYieldAdapter {
    /// Pulls `amount` of the asset from `from` and mints shares to `from`.
    fn deposit(env: Env, from: Address, amount: i128) -> i128 {
        from.require_auth();
        if amount <= 0 {
            err(&env, AdapterError::InvalidAmount)
        }
        let total_shares = get_total_shares(&env);
        let assets_before = pool_assets(&env);
        let shares = if total_shares == 0 || assets_before == 0 {
            amount
        } else {
            mul_div_floor(&env, amount, total_shares, assets_before)
        };
        if shares <= 0 {
            err(&env, AdapterError::InvalidAmount)
        }
        token::Client::new(&env, &asset(&env)).transfer(&from, &env.current_contract_address(), &amount);
        set_shares(
            &env,
            &from,
            get_shares(&env, &from)
                .checked_add(shares)
                .unwrap_or_else(|| err(&env, AdapterError::ArithmeticOverflow)),
        );
        env.storage().instance().set(
            &DataKey::TotalShares,
            &total_shares
                .checked_add(shares)
                .unwrap_or_else(|| err(&env, AdapterError::ArithmeticOverflow)),
        );
        bump(&env);
        DepositEvent {
            from,
            assets: amount,
            shares,
        }
        .publish(&env);
        shares
    }

    /// Burns `shares` held by `owner` and sends the underlying assets to `to`.
    fn withdraw(env: Env, owner: Address, to: Address, shares: i128) -> i128 {
        owner.require_auth();
        if shares <= 0 {
            err(&env, AdapterError::InvalidAmount)
        }
        let assets = mul_div_floor(&env, shares, pool_assets(&env), get_total_shares(&env));
        burn_and_send(&env, &owner, &to, shares, assets);
        bump(&env);
        assets
    }

    /// Sends exactly `assets` to `to`, burning the shares needed (rounded up,
    /// so rounding always favours the remaining pool). Returns shares burned.
    fn withdraw_assets(env: Env, owner: Address, to: Address, assets: i128) -> i128 {
        owner.require_auth();
        if assets <= 0 {
            err(&env, AdapterError::InvalidAmount)
        }
        let shares = mul_div_ceil(&env, assets, get_total_shares(&env), pool_assets(&env));
        burn_and_send(&env, &owner, &to, shares, assets);
        bump(&env);
        shares
    }

    fn preview_assets(env: Env, shares: i128) -> i128 {
        let total = get_total_shares(&env);
        if total == 0 || shares <= 0 {
            return 0;
        }
        mul_div_floor(&env, shares, pool_assets(&env), total)
    }

    fn preview_shares_ceil(env: Env, assets: i128) -> i128 {
        let total = get_total_shares(&env);
        if total == 0 {
            return assets;
        }
        mul_div_ceil(&env, assets, total, pool_assets(&env))
    }

    fn total_assets(env: Env) -> i128 {
        pool_assets(&env)
    }

    fn total_shares(env: Env) -> i128 {
        get_total_shares(&env)
    }

    fn shares_of(env: Env, owner: Address) -> i128 {
        get_shares(&env, &owner)
    }
}
